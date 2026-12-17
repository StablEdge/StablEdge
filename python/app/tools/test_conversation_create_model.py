"""`conversation(action="create")` 指定模型：解析、确认卡、卡上改动与最终采用的模型。"""

from __future__ import annotations

import json
import logging
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.approval_edits import editable_keys, filter_edits
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.llm.model_catalog import CatalogModel
from app.runtime.context import current_thread_id
from app.tools.conversation_constants import (
    APPROVAL_MODEL_KEY,
    APPROVAL_MODEL_NAME,
    APPROVAL_MODEL_UNVERIFIED,
    CREATE_MODEL_EDIT_METADATA_KEY,
    PEER_MODEL_AMBIGUOUS,
    PEER_MODEL_NOT_FOUND,
)
from app.tools.conversation_create_model import create_model_card, create_model_edit, resolve_model
from app.tools.conversation_peer import MODEL_CHANGED_ON_CARD
from app.tools.conversation_tools import conversation

_CATALOG = "app.tools.conversation_create_model.enabled_models"
CATALOG = [
    CatalogModel(key="anthropic/opus", name="Opus 5.5"),
    CatalogModel(key="openai/gpt", name="GPT 6"),
    CatalogModel(key="qwen/a", name="Qwen"),
    CatalogModel(key="qwen/b", name="Qwen"),
]
CREATED = {"ok": True, "thread_id": "thread-new", "title": "任务", "message_id": "pm_2", "chain_id": "c", "hop": 0}
CREATE_ARGS = {"action": "create", "title": "任务", "message": "做事"}
INHERITED_META = {"model_config": {"agent": "anthropic/opus"}}


def _catalog(models: list[CatalogModel]):
    return patch(_CATALOG, AsyncMock(return_value=models))


@pytest.fixture
def main_thread():
    token = current_thread_id.set("thread-a")
    yield
    current_thread_id.reset(token)


# ---- 解析 ----


@pytest.mark.asyncio
@pytest.mark.parametrize("requested", ["openai/gpt", "GPT 6", "gpt 6"])
async def test_resolves_key_then_name_then_case_insensitive_name(requested: str) -> None:
    with _catalog(CATALOG):
        choice, error = await resolve_model(requested)
    assert error == ""
    assert choice is not None and (choice.key, choice.name, choice.unverified) == ("openai/gpt", "GPT 6", False)


@pytest.mark.asyncio
async def test_unknown_model_lists_candidates() -> None:
    with _catalog(CATALOG):
        choice, error = await resolve_model("gemini")
    assert choice is None
    body = json.loads(error)["error"]
    assert body["code"] == PEER_MODEL_NOT_FOUND
    assert {"id": "openai/gpt", "name": "GPT 6"} in body["candidates"]


@pytest.mark.asyncio
async def test_repeated_display_name_is_ambiguous() -> None:
    with _catalog(CATALOG):
        choice, error = await resolve_model("qwen")
    body = json.loads(error)["error"]
    assert choice is None and body["code"] == PEER_MODEL_AMBIGUOUS
    assert [item["id"] for item in body["candidates"]] == ["qwen/a", "qwen/b"]


@pytest.mark.asyncio
async def test_catalog_unavailable_accepts_only_exact_keys() -> None:
    with _catalog([]):
        choice, error = await resolve_model("vendor/model-1")
        rejected, name_error = await resolve_model("Opus 5.5")
    assert error == "" and choice is not None and choice.unverified and choice.key == "vendor/model-1"
    body = json.loads(name_error)["error"]
    assert rejected is None and body["code"] == PEER_MODEL_NOT_FOUND
    assert "model key" in body["message"] and body["candidates"] == []


# ---- 确认卡 ----


@pytest.mark.asyncio
async def test_card_shows_inherited_model_without_fetching_the_catalog() -> None:
    fetch = AsyncMock(return_value=CATALOG)
    with patch(_CATALOG, fetch):
        card, blocked = await create_model_card(dict(CREATE_ARGS), INHERITED_META)
    fetch.assert_not_awaited()
    assert blocked == "" and card[APPROVAL_MODEL_KEY] == "anthropic/opus"


@pytest.mark.asyncio
async def test_card_shows_resolved_and_unverified_models() -> None:
    with _catalog(CATALOG):
        card, _ = await create_model_card({**CREATE_ARGS, "model": "gpt 6"}, INHERITED_META)
    assert (card[APPROVAL_MODEL_KEY], card[APPROVAL_MODEL_NAME], card[APPROVAL_MODEL_UNVERIFIED]) == (
        "openai/gpt",
        "GPT 6",
        False,
    )
    with _catalog([]):
        card, _ = await create_model_card({**CREATE_ARGS, "model": "vendor/x"}, {})
    assert card[APPROVAL_MODEL_UNVERIFIED] is True


@pytest.mark.asyncio
async def test_invalid_model_blocks_before_the_card() -> None:
    asked = AsyncMock(return_value=ApprovalOutcome.APPROVED)
    with _catalog(CATALOG), patch.object(permission_manager, "request_approval_outcome", asked):
        result = await confirm_before_run(
            "conversation", {**CREATE_ARGS, "model": "nope"}, "c1", {"thread_id": "t1"}, {"metadata": {}}
        )
    asked.assert_not_awaited()
    assert json.loads(result.blocked_message)["error"]["code"] == PEER_MODEL_NOT_FOUND


@pytest.mark.asyncio
async def test_model_changed_on_card_is_attested_as_from_to() -> None:
    async def _approve_with_edit(**kwargs) -> ApprovalOutcome:
        assert kwargs["tool_input"][APPROVAL_MODEL_KEY] == "anthropic/opus"
        permission_manager._edits[kwargs["approval_id"]] = {"model": "openai/gpt"}
        return ApprovalOutcome.APPROVED

    with patch.object(permission_manager, "request_approval_outcome", _approve_with_edit):
        result = await confirm_before_run(
            "conversation", dict(CREATE_ARGS), "c1", {"thread_id": "t1", **INHERITED_META}, {"metadata": {}}
        )
    assert result.blocked_message == ""
    assert result.attestation_metadata()[CREATE_MODEL_EDIT_METADATA_KEY] == {
        "from": "anthropic/opus",
        "to": "openai/gpt",
    }


def test_unchanged_model_is_not_an_edit() -> None:
    permission_manager._edits["a1"] = {"model": "anthropic/opus"}
    assert create_model_edit("a1", {APPROVAL_MODEL_KEY: "anthropic/opus"}) is None
    assert create_model_edit("a1", {APPROVAL_MODEL_KEY: "anthropic/opus"}) is None, "取走后不残留"


# ---- edits 白名单 ----


def test_edits_whitelist_drops_other_keys_and_logs_names_only(caplog: pytest.LogCaptureFixture) -> None:
    allowed = editable_keys("conversation", {"action": "create"})
    assert allowed == frozenset({"model", "reasoning_effort"})
    assert editable_keys("conversation", {"action": "send"}) == frozenset()
    with caplog.at_level(logging.WARNING):
        kept = filter_edits("a1", allowed, {"model": " openai/gpt ", "title": "secret-title", "message": 3})
    assert kept == {"model": "openai/gpt"}
    assert "title" in caplog.text and "message" in caplog.text
    assert "secret-title" not in caplog.text


def test_submit_keeps_edits_only_for_approved_editable_cards() -> None:
    from app.agent.services.tool_permissions import _PendingApproval

    permission_manager._pending["ok"] = _PendingApproval(editable=frozenset({"model"}))
    permission_manager._pending["plain"] = _PendingApproval()
    permission_manager._pending["denied"] = _PendingApproval(editable=frozenset({"model"}))
    try:
        permission_manager.submit_approval_with_tool("ok", True, edits={"model": "openai/gpt", "x": "y"})
        permission_manager.submit_approval_with_tool("plain", True, edits={"model": "openai/gpt"})
        permission_manager.submit_approval_with_tool("denied", False, edits={"model": "openai/gpt"})
        assert permission_manager.take_edits("ok") == {"model": "openai/gpt"}
        assert permission_manager.take_edits("plain") == {}
        assert permission_manager.take_edits("denied") == {}
    finally:
        for key in ("ok", "plain", "denied"):
            permission_manager._pending.pop(key, None)


# ---- 工具执行：最终模型 ----


async def _create(args: dict, metadata: dict) -> tuple[dict, AsyncMock]:
    with patch("app.tools.conversation_tools._proxy") as factory:
        factory.return_value.peer_create = AsyncMock(return_value=CREATED)
        result = await conversation.ainvoke(args, config={"metadata": metadata})
    return json.loads(result), factory.return_value.peer_create


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_specified_model_is_sent_to_the_host() -> None:
    with _catalog(CATALOG):
        _, peer_create = await _create({**CREATE_ARGS, "model": "GPT 6"}, INHERITED_META)
    assert peer_create.await_args.args[0]["model_key"] == "openai/gpt"


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_unspecified_model_reuses_the_current_one() -> None:
    _, peer_create = await _create(dict(CREATE_ARGS), INHERITED_META)
    assert peer_create.await_args.args[0]["model_key"] == "anthropic/opus"
    _, bare = await _create(dict(CREATE_ARGS), {})
    assert "model_key" not in bare.await_args.args[0], "取不到当前模型时请求体与以前一致"


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_card_edit_wins_and_is_reported() -> None:
    edit = {"from": "anthropic/opus", "to": "GPT 6"}
    with _catalog(CATALOG):
        result, peer_create = await _create(
            {**CREATE_ARGS, "model": "Opus 5.5"}, {**INHERITED_META, CREATE_MODEL_EDIT_METADATA_KEY: edit}
        )
    assert peer_create.await_args.args[0]["model_key"] == "openai/gpt"
    assert result[MODEL_CHANGED_ON_CARD] == {"from": "anthropic/opus", "to": "openai/gpt"}


@pytest.mark.asyncio
@pytest.mark.usefixtures("main_thread")
async def test_invalid_card_edit_is_a_rejection_not_a_fallback() -> None:
    edit = {"from": "anthropic/opus", "to": "forged-model"}
    with _catalog(CATALOG):
        result, peer_create = await _create(
            {**CREATE_ARGS, "model": "GPT 6"}, {**INHERITED_META, CREATE_MODEL_EDIT_METADATA_KEY: edit}
        )
    peer_create.assert_not_awaited()
    assert result["error"]["code"] == PEER_MODEL_NOT_FOUND
