from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager


@pytest.mark.asyncio
async def test_attended_memory_write_is_single_call_even_when_safety_is_disabled() -> None:
    captured: dict = {}

    async def approve(**kwargs):
        captured.update(kwargs)
        return ApprovalOutcome.APPROVED

    tool_input = {
        "action": "append",
        "scope": "project",
        "note": "secret durable fact",
        "tags": ["architecture"],
    }
    with patch.object(permission_manager, "request_approval_outcome", approve):
        result = await confirm_before_run(
            "memory",
            tool_input,
            "call-1",
            {
                "thread_id": "thread-1",
                "agent_safety_confirmation_enabled": False,
            },
            {"configurable": {"thread_id": "thread-1"}},
        )

    assert result.blocked_message == ""
    assert result.memory_attestation is not None
    assert captured["allow_session_wide"] is False
    assert captured["turn_wide_allowed"] is False
    assert captured["event_extra"]["approval_scope"] == APPROVAL_SCOPE_SINGLE_CALL
    assert captured["tool_input"]["summary"] == "secret durable fact"
    assert "note" not in captured["tool_input"]


async def _captured_card(tool_input: dict, proxy: MagicMock) -> dict:
    captured: dict = {}

    async def approve(**kwargs):
        captured.update(kwargs)
        return ApprovalOutcome.APPROVED

    with (
        patch.object(permission_manager, "request_approval_outcome", approve),
        patch("app.tools.memory_tools._proxy", return_value=proxy),
    ):
        await confirm_before_run(
            "memory",
            tool_input,
            "call-1",
            {"thread_id": "thread-1"},
            {"configurable": {"thread_id": "thread-1"}},
        )
    return captured["tool_input"]


@pytest.mark.asyncio
async def test_deep_append_card_shows_kind_title_and_scope_budget() -> None:
    proxy = MagicMock()
    proxy.memory_read = AsyncMock(
        return_value={"deep": [{"id": "mem-1", "text": "一二三"}, {"id": "mem-2", "text": "四五"}]}
    )
    card = await _captured_card(
        {"action": "append", "scope": "user", "kind": "deep", "note": "回复用简体中文"},
        proxy,
    )

    assert (card["kind"], card["scope"], card["title"]) == ("deep", "user", "")
    assert card["deep_usage"] == {"entries": 2, "chars": 5}
    proxy.memory_read.assert_awaited_once_with("user", "thread-1")


@pytest.mark.asyncio
async def test_promote_card_shows_current_entry_and_excludes_it_from_budget() -> None:
    proxy = MagicMock()
    proxy.memory_get = AsyncMock(
        return_value={"id": "mem-9", "scope": "project", "kind": "experience", "title": "发布流程", "revision": 3}
    )
    proxy.memory_read = AsyncMock(return_value={"deep": [{"id": "mem-1", "text": "abcd"}]})
    card = await _captured_card(
        {"action": "update", "memory_id": "mem-9", "kind": "deep", "text": "先打 tag", "expected_revision": 3},
        proxy,
    )

    assert card["scope"] == "project"
    assert (card["current_kind"], card["current_title"]) == ("experience", "发布流程")
    assert card["deep_usage"] == {"entries": 1, "chars": 4}


@pytest.mark.asyncio
async def test_card_context_failure_still_requests_approval() -> None:
    proxy = MagicMock()
    proxy.memory_get = AsyncMock(side_effect=RuntimeError("gateway down"))
    card = await _captured_card(
        {"action": "forget", "memory_id": "mem-9", "expected_revision": 1},
        proxy,
    )

    assert card["memory_id"] == "mem-9"
    assert "deep_usage" not in card


@pytest.mark.asyncio
async def test_exact_duplicate_append_is_answered_without_a_card() -> None:
    async def unexpected(**_kwargs):
        raise AssertionError("exact duplicate must not request approval")

    proxy = MagicMock()
    proxy.memory_duplicate = AsyncMock(
        return_value={
            "norm_hash": "h",
            "workspace_uuid": "ws",
            "duplicate": {"id": "mem-5", "revision": 2, "match": "exact"},
        }
    )
    with (
        patch.object(permission_manager, "request_approval_outcome", unexpected),
        patch("app.tools.memory_tools._proxy", return_value=proxy),
    ):
        result = await confirm_before_run(
            "memory",
            {"action": "append", "scope": "project", "text": "已经记过的一句话"},
            "call-1",
            {"thread_id": "thread-1"},
            {"configurable": {"thread_id": "thread-1"}},
        )

    assert "mem-5" in result.blocked_message
    assert result.memory_attestation is None


@pytest.mark.asyncio
async def test_memory_read_does_not_request_approval() -> None:
    async def unexpected(**_kwargs):
        raise AssertionError("read must not request approval")

    with patch.object(permission_manager, "request_approval_outcome", unexpected):
        result = await confirm_before_run(
            "memory",
            {"action": "read", "scope": "project"},
            "call-1",
            {"thread_id": "thread-1"},
            {"configurable": {"thread_id": "thread-1"}},
        )

    assert result.blocked_message == ""
    assert result.memory_attestation is None
