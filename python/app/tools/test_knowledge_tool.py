from __future__ import annotations

import asyncio
import json
import time
from contextlib import asynccontextmanager
from unittest.mock import patch

import pytest
from pydantic import ValidationError

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.nodes.tool_execution import execute_partitioned, partition_tool_calls
from app.agent.services.file_approval import requires_agent_safety_confirmation, validate_action_name_for_confirmation
from app.agent.services.knowledge_approval import (
    KNOWLEDGE_APPROVAL_METADATA_KEY,
    build_knowledge_attestation,
    validate_knowledge_attestation,
)
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.mode_policy import READONLY_TOOLS, filter_tools_by_mode
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.agent.services.unattended_policy import (
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    is_tool_allowed_unattended,
)
from app.credentials.testing import installed_lease
from app.knowledge.client import StorageClient
from app.knowledge.fake_storage import BACKEND_URL, DOC_UUID, LIBRARY_UUID, FakeStorage
from app.knowledge.versions import read_versions
from app.tools.deferred_tool_constants import DEFERRED_TOOL_SUMMARIES
from app.tools.knowledge_tool import ALL_KNOWLEDGE_TOOLS, KnowledgeInput, knowledge

THREAD = "thread-kb-tool"
TOKEN = "sk-knowledge-tool-token-456"
UPDATE = {"action": "update", "object_uuid": DOC_UUID, "content": "### 步骤\n\n新段落\n"}


@pytest.fixture(autouse=True)
def _lease():
    read_versions().clear()
    with installed_lease(agent_backend_url="https://dab.test", token=TOKEN, backend_url=BACKEND_URL):
        yield
    read_versions().clear()


@asynccontextmanager
async def _fake_backend(fake: FakeStorage):
    async with fake.client() as http:
        with patch("app.knowledge.service.StorageClient", side_effect=lambda: StorageClient(http)):
            yield


def _config(**metadata) -> dict:
    return {"metadata": {"thread_id": THREAD, **metadata}, "configurable": {"thread_id": THREAD}}


def test_registered_as_deferred_agent_tool_outside_readonly_baseline() -> None:
    assert ALL_KNOWLEDGE_TOOLS == [knowledge]
    assert "knowledge" in DEFERRED_TOOL_SUMMARIES
    assert "knowledge" not in READONLY_TOOLS
    # Chat 只拿到受限版 knowledge（云盘只读动作），断言见 app/knowledge/test_drive_scope.py。
    assert "knowledge" in {tool.name for tool in filter_tools_by_mode(ALL_KNOWLEDGE_TOOLS, "chat")}
    assert "knowledge" in {tool.name for tool in filter_tools_by_mode(ALL_KNOWLEDGE_TOOLS, "agent")}


def test_schema_exposes_exactly_the_first_phase_actions() -> None:
    schema = json.dumps(knowledge.tool_call_schema.model_json_schema(), ensure_ascii=False)
    for action in ("list", "search", "retrieve", "outline", "read", "create", "update", "rename"):
        assert f'"const": "{action}"' in schema
    for absent in ("delete", "move", "embedding_models"):
        assert f'"const": "{absent}"' not in schema
    assert "###" in knowledge.description and "AND" in knowledge.description
    assert "narrower scope than search" in knowledge.description


def test_retrieve_schema_bounds_and_scope() -> None:
    parsed = KnowledgeInput.model_validate({"action": "retrieve", "query": "住宿"}).root.model_dump()
    assert parsed["top_k"] == 10 and parsed["mode"] == "hybrid" and parsed["embedding_model_uuid"] is None
    model = "9" * 32
    explicit = KnowledgeInput.model_validate({"action": "retrieve", "query": "住宿", "embedding_model_uuid": model})
    assert explicit.root.model_dump()["embedding_model_uuid"] == model
    for bad in ({"top_k": 0}, {"top_k": 51}, {"mode": "semantic"}, {"chunk_uuid": "x"}):
        with pytest.raises(ValidationError):
            KnowledgeInput.model_validate({"action": "retrieve", "query": "住宿", **bad})


def test_confirmation_rules_per_action() -> None:
    for action in ("list", "search", "retrieve", "outline", "read", "create"):
        assert not requires_agent_safety_confirmation("knowledge", {"action": action}, True)
    for action in ("update", "rename"):
        assert requires_agent_safety_confirmation("knowledge", {"action": action}, False)
        assert validate_action_name_for_confirmation("knowledge", {"action": action}) == ""


@pytest.mark.asyncio
async def test_write_without_attestation_is_refused() -> None:
    fake = FakeStorage()
    async with _fake_backend(fake):
        result = await knowledge.ainvoke(UPDATE, config=_config())
    assert "KNOWLEDGE_APPROVAL_REQUIRED" in result
    assert not fake.requests


def test_attestation_binds_parameters_and_thread() -> None:
    attestation = build_knowledge_attestation(
        approval_id="a", tool_name="knowledge", tool_input=UPDATE, parent_thread_id=THREAD, tool_call_id="c"
    )
    raw = attestation.to_dict()
    assert validate_knowledge_attestation(raw, tool_name="knowledge", tool_input=UPDATE, parent_thread_id=THREAD)
    tampered = {**UPDATE, "content": "### 偷换\n"}
    assert not validate_knowledge_attestation(raw, tool_name="knowledge", tool_input=tampered, parent_thread_id=THREAD)
    assert not validate_knowledge_attestation(raw, tool_name="knowledge", tool_input=UPDATE, parent_thread_id="other")
    stale = {**raw, "issued_at_ms": int(time.time() * 1000) - 10 * 60 * 1000}
    assert not validate_knowledge_attestation(stale, tool_name="knowledge", tool_input=UPDATE, parent_thread_id=THREAD)
    unattended = {**raw, "decision_source": "unattended:full"}
    assert not validate_knowledge_attestation(
        unattended, tool_name="knowledge", tool_input=UPDATE, parent_thread_id=THREAD
    )


@pytest.mark.asyncio
async def test_update_card_is_single_call_with_rendered_diff() -> None:
    fake = FakeStorage()
    captured: dict = {}

    async def approve(**kwargs):
        captured.update(kwargs)
        return ApprovalOutcome.APPROVED

    async with _fake_backend(fake):
        await knowledge.ainvoke({"action": "read", "object_uuid": DOC_UUID}, config=_config())
        with patch.object(permission_manager, "request_approval_outcome", approve):
            result = await confirm_before_run(
                "knowledge", UPDATE, "call-1", {"thread_id": THREAD, "agent_safety_confirmation_enabled": False}, {}
            )
    assert result.blocked_message == ""
    assert result.knowledge_attestation is not None
    assert KNOWLEDGE_APPROVAL_METADATA_KEY in result.attestation_metadata()
    assert captured["allow_session_wide"] is False
    assert captured["turn_wide_allowed"] is False
    assert captured["event_extra"]["approval_scope"] == APPROVAL_SCOPE_SINGLE_CALL
    card = captured["tool_input"]
    # UPDATE 删掉了「卸载」一节：删除的块也要出现在修改前一侧。
    assert card["hunks"][0]["before"] == "旧段落\n\n### 卸载\n\n删除即可"
    assert card["hunks"][0]["after"] == "新段落"
    assert "content" not in card


@pytest.mark.asyncio
async def test_folder_rename_goes_through_single_call_card_then_writes() -> None:
    fake = FakeStorage()
    cards: list[dict] = []

    async def approve(**kwargs):
        cards.append(kwargs)
        return ApprovalOutcome.APPROVED

    rename = {"action": "rename", "object_uuid": LIBRARY_UUID, "name": "产品手册v2"}
    async with _fake_backend(fake):
        with patch.object(permission_manager, "request_approval_outcome", approve):
            (result,) = await execute_partitioned(
                partition_tool_calls([{"name": "knowledge", "id": "n", "args": rename}]),
                {"knowledge": knowledge},
                asyncio.Semaphore(1),
                {"metadata": {"thread_id": THREAD, "chat_mode": "agent"}, "configurable": {"thread_id": THREAD}},
            )
    (card,) = cards
    assert card["event_extra"]["approval_scope"] == APPROVAL_SCOPE_SINGLE_CALL
    assert card["tool_input"]["object_kind"] == "folder" and card["tool_input"]["action_name"] == "重命名知识库"
    assert card["tool_input"]["old_name"] == "产品手册" and card["tool_input"]["new_name"] == "产品手册v2"
    assert json.loads(result[1]["output"])["renamed"]["kind"] == "folder"
    assert fake.docs[LIBRARY_UUID]["name"] == "产品手册v2"


@pytest.mark.asyncio
async def test_doomed_update_is_not_shown_to_user() -> None:
    async def fail(**_kwargs):
        raise AssertionError("card must not be shown")

    async with _fake_backend(FakeStorage()):
        with patch.object(permission_manager, "request_approval_outcome", fail):
            result = await confirm_before_run("knowledge", UPDATE, "call-1", {"thread_id": THREAD}, {})
    assert "KNOWLEDGE_READ_REQUIRED" in result.blocked_message


@pytest.mark.asyncio
async def test_search_read_update_end_to_end_through_tool_node() -> None:
    fake = FakeStorage()
    cards: list[dict] = []

    async def approve(**kwargs):
        cards.append(kwargs)
        return ApprovalOutcome.APPROVED

    calls = [
        {"name": "knowledge", "id": "s", "args": {"action": "search", "query": "旧段落", "library_uuid": LIBRARY_UUID}},
        {"name": "knowledge", "id": "r", "args": {"action": "read", "object_uuid": DOC_UUID}},
        {"name": "knowledge", "id": "u", "args": UPDATE},
        {"name": "knowledge", "id": "c", "args": {"action": "create", "library_uuid": LIBRARY_UUID, "name": "新文档"}},
    ]
    async with _fake_backend(fake):
        with patch.object(permission_manager, "request_approval_outcome", approve):
            results = []
            for call in calls:
                results += await execute_partitioned(
                    partition_tool_calls([call]),
                    {"knowledge": knowledge},
                    asyncio.Semaphore(1),
                    {"metadata": {"thread_id": THREAD, "chat_mode": "agent"}, "configurable": {"thread_id": THREAD}},
                )
    outputs = [trace["output"] for _message, trace in results]
    assert json.loads(outputs[0])["documents"][0]["object_uuid"] == DOC_UUID
    assert json.loads(outputs[2])["updated"]["object_uuid"] == DOC_UUID
    assert json.loads(outputs[3])["created"]["name"] == "新文档"
    assert len(cards) == 1 and cards[0]["tool_input"]["action"] == "update"
    assert fake.docs[DOC_UUID]["content"] == UPDATE["content"]
    assert all(TOKEN not in output for output in outputs)


def test_read_schema_accepts_section_index_zero_and_rejects_negative() -> None:
    parsed = KnowledgeInput.model_validate({"action": "read", "object_uuid": DOC_UUID, "section_index": 0})
    assert parsed.root.model_dump()["section_index"] == 0
    with pytest.raises(ValidationError):
        KnowledgeInput.model_validate({"action": "read", "object_uuid": DOC_UUID, "section_index": -1})
    assert "section_index" in knowledge.description and "has_more" in knowledge.description
