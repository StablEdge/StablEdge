"""云盘写动作的审批面：每次确认、证明绑定参数、Chat / researcher 拿不到（无人值守按档见 test_knowledge_drive_unattended.py）。

判定层（tool_protocol / knowledge_approval / unattended_policy / mode_policy / confirm_before_run）
与经 ``knowledge`` 工具 schema 的端到端测试；drive 输入模型已由云盘 A 并入 ``KnowledgeInput``。
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from typing import Any
from unittest.mock import patch

import httpx
import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.nodes.tool_execution import execute_partitioned, partition_tool_calls
from app.agent.services.file_approval import requires_agent_safety_confirmation, validate_action_name_for_confirmation
from app.agent.services.knowledge_approval import (
    KNOWLEDGE_ACTION_NAMES,
    build_knowledge_attestation,
    knowledge_params_sha256,
    validate_knowledge_attestation,
)
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.mode_policy import filter_tools_by_mode, is_tool_allowed
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.agent.services.tool_protocol import (
    KNOWLEDGE_DRIVE_WRITE_ACTIONS,
    KNOWLEDGE_WRITE_ACTIONS,
    is_knowledge_write,
    is_readonly_tool_call,
)
from app.agent.services.unattended_policy import (
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    is_tool_allowed_unattended,
)
from app.credentials.testing import installed_lease
from app.knowledge.client import StorageClient
from app.knowledge.drive_constants import DRIVE_CLOUD_WRITE_ACTIONS
from app.primitives.function_calling import convert_to_tool_schema
from app.tools.knowledge_tool import KnowledgeInput, knowledge

THREAD = "thread-drive-approval"
TOKEN = "sk-drive-approval-token-321"
FOLDER = "a" * 32
FILE = "b" * 32
CALLS: dict[str, dict[str, Any]] = {
    "drive_mkdir": {"action": "drive_mkdir", "parent_uuid": FOLDER, "name": "新目录"},
    "drive_upload": {"action": "drive_upload", "path": "out/报表.xlsx", "parent_uuid": FOLDER},
    "drive_replace": {"action": "drive_replace", "object_uuid": FILE, "path": "out/季度.xlsx"},
    "drive_favorite": {"action": "drive_favorite", "object_uuid": FILE, "favorited": True},
}
#: 每个动作篡改一个它独有的参数后，证明必须失效。
TAMPERED: dict[str, dict[str, Any]] = {
    "drive_mkdir": {"parent_uuid": "c" * 32},
    "drive_upload": {"path": "out/../../secret.txt"},
    "drive_replace": {"path": "out/other.xlsx"},
    "drive_favorite": {"favorited": False},
}


@pytest.fixture(autouse=True)
def _lease():
    with installed_lease(agent_backend_url="https://dab.test", token=TOKEN, backend_url="https://userbackend.test"):
        yield


def _backend(request: httpx.Request) -> httpx.Response:
    path = request.url.path.removeprefix("/api/v1/storage").strip("/")
    if request.method == "GET" and path == FOLDER:
        data = {"uuid": FOLDER, "name": "报表", "object_kind": "folder", "is_dir": True}
    elif request.method == "GET" and path == FILE:
        data = {"uuid": FILE, "name": "季度.xlsx", "object_kind": "file", "size_bytes": 10, "updated_at": "t"}
    elif request.method == "PATCH":
        body = json.loads(request.content)
        data = {"object_uuid": body["object_uuid"], "favorited": body["favorited"], "favorited_at": None}
    else:
        return httpx.Response(404, json={"code": 404, "message": "x", "data": None})
    return httpx.Response(200, json={"code": 0, "message": "ok", "data": data})


class _Gateway:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    async def cloud_drive_upload(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        return {"path": "D:/ws/" + kwargs["path"], "fileName": "季度.xlsx", "sizeBytes": 20}


# ---- 判定层：现在就能跑 ----


def test_drive_writes_join_knowledge_write_set() -> None:
    assert KNOWLEDGE_DRIVE_WRITE_ACTIONS == DRIVE_CLOUD_WRITE_ACTIONS
    assert KNOWLEDGE_DRIVE_WRITE_ACTIONS <= KNOWLEDGE_WRITE_ACTIONS
    assert {"update", "rename"} <= KNOWLEDGE_WRITE_ACTIONS
    for action in DRIVE_CLOUD_WRITE_ACTIONS:
        assert is_knowledge_write("knowledge", {"action": action})
        assert not is_readonly_tool_call("knowledge", {"action": action})
        assert KNOWLEDGE_ACTION_NAMES[action]


def test_every_drive_write_requires_confirmation_each_time() -> None:
    for action in DRIVE_CLOUD_WRITE_ACTIONS:
        # 即使关掉 Agent 安全确认，也必须弹卡。
        assert requires_agent_safety_confirmation("knowledge", {"action": action}, False)
        assert validate_action_name_for_confirmation("knowledge", {"action": action}) == ""


def test_chat_mode_cannot_run_drive_writes() -> None:
    for action in DRIVE_CLOUD_WRITE_ACTIONS:
        assert not is_tool_allowed("knowledge", "chat", tool_input={"action": action})
        assert is_tool_allowed("knowledge", "agent", tool_input={"action": action})
    _assert_wire_has_no_drive_writes(filter_tools_by_mode([knowledge], "chat"))


def test_researcher_tool_surface_has_no_drive_writes() -> None:
    from app.api.agent.deps import _get_research_tools

    _assert_wire_has_no_drive_writes(_get_research_tools([knowledge]))


def _assert_wire_has_no_drive_writes(tools: list[Any]) -> None:
    """受限面的 knowledge 必须存在，且发给模型的 schema 里没有任何云盘写动作分支。

    受限面的 knowledge 由 ``restrict_tool_actions`` 生成，``args_schema`` 是 JSON schema 字典而非
    pydantic 模型，因此按模型实际收到的 wire 形状（``convert_to_tool_schema``，含描述）取 schema。
    按整词匹配、任何位置都不得出现：裸子串会把只读的 ``drive_favorites`` 误判成 ``drive_favorite``。
    """
    matches = [tool for tool in tools if tool.name == knowledge.name]
    assert len(matches) == 1
    wire = json.dumps(convert_to_tool_schema(matches[0]), ensure_ascii=False)
    assert '"const": "drive_list"' in wire
    for action in DRIVE_CLOUD_WRITE_ACTIONS:
        assert not re.search(rf"\b{action}\b", wire), action


def test_legacy_hash_is_unchanged_for_update_and_rename() -> None:
    """扩展哈希字段只在参数出现时加入：update / rename 的旧哈希值不变。"""
    import hashlib

    args = {"action": "rename", "object_uuid": FILE, "name": "新名"}
    legacy = {"tool": "knowledge", "action": "rename", "object_uuid": FILE, "name": "新名", "content": ""}
    encoded = json.dumps(legacy, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    assert knowledge_params_sha256("knowledge", args) == hashlib.sha256(encoded).hexdigest()


@pytest.mark.parametrize("action", sorted(CALLS))
def test_attestation_binds_drive_parameters(action: str) -> None:
    call = CALLS[action]
    raw = build_knowledge_attestation(
        approval_id="a", tool_name="knowledge", tool_input=call, parent_thread_id=THREAD, tool_call_id="c"
    ).to_dict()
    assert validate_knowledge_attestation(raw, tool_name="knowledge", tool_input=call, parent_thread_id=THREAD)
    tampered = {**call, **TAMPERED[action]}
    assert not validate_knowledge_attestation(raw, tool_name="knowledge", tool_input=tampered, parent_thread_id=THREAD)
    other_action = {**call, "action": "drive_upload" if action != "drive_upload" else "drive_mkdir"}
    assert not validate_knowledge_attestation(
        raw, tool_name="knowledge", tool_input=other_action, parent_thread_id=THREAD
    )
    stale = {**raw, "issued_at_ms": int(time.time() * 1000) - 6 * 60 * 1000}
    assert not validate_knowledge_attestation(stale, tool_name="knowledge", tool_input=call, parent_thread_id=THREAD)


@pytest.mark.asyncio
@pytest.mark.parametrize("action", sorted(CALLS))
async def test_drive_card_is_single_call_with_display_fields(action: str) -> None:
    captured: dict[str, Any] = {}

    async def approve(**kwargs):
        captured.update(kwargs)
        return ApprovalOutcome.APPROVED

    gateway = _Gateway()
    async with httpx.AsyncClient(transport=httpx.MockTransport(_backend)) as http:
        with (
            patch("app.knowledge.service.StorageClient", side_effect=lambda: StorageClient(http)),
            patch("app.knowledge.drive_client._gateway", return_value=gateway),
            patch.object(permission_manager, "request_approval_outcome", approve),
        ):
            result = await confirm_before_run(
                "knowledge",
                CALLS[action],
                "call-1",
                {"thread_id": THREAD, "agent_safety_confirmation_enabled": False},
                {},
            )
    assert result.blocked_message == ""
    assert result.knowledge_attestation is not None
    assert captured["allow_session_wide"] is False and captured["turn_wide_allowed"] is False
    assert captured["event_extra"]["approval_scope"] == APPROVAL_SCOPE_SINGLE_CALL
    card = captured["tool_input"]
    assert card["action"] == action and card["action_name"] == KNOWLEDGE_ACTION_NAMES[action]
    expected = {
        "drive_mkdir": ("parent_name", "name"),
        "drive_upload": ("local_path", "size_bytes", "parent_name"),
        "drive_replace": ("old_size_bytes", "new_size_bytes", "old_updated_at", "local_path"),
        "drive_favorite": ("name", "favorited"),
    }[action]
    assert all(key in card for key in expected)
    assert all(call["mode"] == "stat" for call in gateway.calls), "确认前只 stat，不上传"
    assert TOKEN not in json.dumps(card, ensure_ascii=False)


# ---- 工具级端到端：drive 输入已并入 schema ----


def test_schema_has_drive_writes_but_no_delete_or_visibility() -> None:
    assert '"drive_upload"' in json.dumps(KnowledgeInput.model_json_schema())
    schema = json.dumps(knowledge.tool_call_schema.model_json_schema(), ensure_ascii=False)
    for action in DRIVE_CLOUD_WRITE_ACTIONS:
        assert f'"const": "{action}"' in schema
    for absent in ("drive_delete", "delete", "visibility", "drive_visibility"):
        assert f'"const": "{absent}"' not in schema
    assert '"visibility"' not in schema


@pytest.mark.asyncio
async def test_tool_refuses_drive_write_without_attestation() -> None:
    gateway = _Gateway()
    with patch("app.knowledge.drive_client._gateway", return_value=gateway):
        result = await knowledge.ainvoke(
            CALLS["drive_upload"], config={"metadata": {"thread_id": THREAD}, "configurable": {"thread_id": THREAD}}
        )
    assert "KNOWLEDGE_APPROVAL_REQUIRED" in result and not gateway.calls


@pytest.mark.asyncio
async def test_favorite_end_to_end_through_tool_node() -> None:
    cards: list[dict] = []

    async def approve(**kwargs):
        cards.append(kwargs)
        return ApprovalOutcome.APPROVED

    async with httpx.AsyncClient(transport=httpx.MockTransport(_backend)) as http:
        with (
            patch("app.knowledge.service.StorageClient", side_effect=lambda: StorageClient(http)),
            patch.object(permission_manager, "request_approval_outcome", approve),
        ):
            (result,) = await execute_partitioned(
                partition_tool_calls([{"name": "knowledge", "id": "f", "args": CALLS["drive_favorite"]}]),
                {"knowledge": knowledge},
                asyncio.Semaphore(1),
                {"metadata": {"thread_id": THREAD, "chat_mode": "agent"}, "configurable": {"thread_id": THREAD}},
            )
    assert len(cards) == 1 and cards[0]["tool_input"]["action"] == "drive_favorite"
    assert json.loads(result[1]["output"])["favorite"]["favorited"] is True
