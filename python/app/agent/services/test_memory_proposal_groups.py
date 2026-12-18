"""长期记忆确认卡合卡（Q-286）：同内容多卡合一、作答全组生效、领头离开时接任。"""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.eventbus.names import CUSTOM_EVENT_TOOL_PERMISSION_GROUP as EVENT_TOOL_PERMISSION_GROUP
from app.agent.eventbus.names import CUSTOM_EVENT_TOOL_PERMISSION_SETTLED as EVENT_TOOL_PERMISSION_SETTLED
from app.agent.services import memory_proposal_groups as groups_module
from app.agent.services import tool_permissions
from app.agent.services.approval_pending import (
    APPROVAL_NOT_PENDING,
    ENDED_REASON_STREAM_ENDED,
    ENDED_REASON_TIMEOUT,
    ENDED_REASON_UNKNOWN,
)
from app.agent.services.tool_permissions import ApprovalOutcome, ToolPermissionManager
from app.tools.card_mirror import CardMirror
from app.tools.memory_constants import MEMORY_GROUP_CARD_FIELD

_KEY = {"action": "append", "scope": "user", "workspace_uuid": "", "kind": "deep", "content_key": "h1"}


def _card(content_key: str = "h1") -> dict:
    return {
        "action": "append",
        "summary": "回复用简体中文",
        MEMORY_GROUP_CARD_FIELD: {**_KEY, "content_key": content_key},
    }


@contextmanager
def _patched():
    dispatch = AsyncMock()
    mirrors: list[str] = []

    def open_confirm(approval_id, *_args, **_kwargs):
        mirrors.append(approval_id)
        return CardMirror()

    with (
        patch.object(tool_permissions, "dispatch", new=dispatch),
        patch.object(groups_module, "dispatch", new=dispatch),
        patch("app.tools.card_mirror.open_confirm", side_effect=open_confirm),
    ):
        yield dispatch, mirrors


async def _ask(manager: ToolPermissionManager, approval_id: str, *, timeout: float = 5, card: dict | None = None):
    task = asyncio.create_task(
        manager.request_approval_outcome(
            approval_id, "memory", card or _card(), config={"metadata": {}}, timeout_seconds=timeout
        )
    )
    for _ in range(200):
        if approval_id in manager._pending:
            break
        await asyncio.sleep(0)
    await asyncio.sleep(0)
    return task


async def _settle_loop() -> None:
    for _ in range(20):
        await asyncio.sleep(0)


def _events(dispatch: AsyncMock, name: str) -> list[dict]:
    return [call.args[1] for call in dispatch.await_args_list if call.args[0] == name]


@pytest.mark.asyncio
async def test_three_identical_cards_share_one_mirror_and_one_answer() -> None:
    manager = ToolPermissionManager()
    with _patched() as (dispatch, mirrors):
        tasks = [await _ask(manager, f"t{i}:memory:c{i}") for i in range(3)]
        await _settle_loop()

        requests = _events(dispatch, "tool_permission_request")
        assert len({event["group_id"] for event in requests}) == 1
        assert [event["group_leader"] for event in requests] == [True, False, False]
        assert all(MEMORY_GROUP_CARD_FIELD not in event["tool_input"] for event in requests)
        assert mirrors == ["t0:memory:c0"]
        assert _events(dispatch, EVENT_TOOL_PERMISSION_GROUP)[-1]["group_size"] == 3

        assert manager.submit_approval("t1:memory:c1", True)
        outcomes = await asyncio.gather(*tasks)

    assert outcomes == [ApprovalOutcome.APPROVED] * 3
    settled = _events(dispatch, EVENT_TOOL_PERMISSION_SETTLED)
    assert sorted(event["approval_id"] for event in settled) == [f"t{i}:memory:c{i}" for i in range(3)]
    assert {event["outcome"] for event in settled} == {"approved"}


@pytest.mark.asyncio
async def test_each_member_keeps_its_own_pending_entry() -> None:
    """全组作答后各成员仍按自己的 approval_id 醒来，审批证明由各自调用生成（宿主校验不变）。"""
    manager = ToolPermissionManager()
    with _patched():
        first = await _ask(manager, "t0:memory:a")
        second = await _ask(manager, "t1:memory:b")
        assert set(manager._pending) == {"t0:memory:a", "t1:memory:b"}
        assert manager.submit_approval("t0:memory:a", False)
        assert await first is ApprovalOutcome.REJECTED
        assert await second is ApprovalOutcome.REJECTED
    assert manager._pending == {}


@pytest.mark.asyncio
async def test_different_content_is_not_grouped() -> None:
    manager = ToolPermissionManager()
    with _patched() as (dispatch, mirrors):
        first = await _ask(manager, "t0:memory:a", card=_card("h1"))
        second = await _ask(manager, "t1:memory:b", card=_card("h2"))
        assert mirrors == ["t0:memory:a", "t1:memory:b"]
        assert manager.submit_approval("t0:memory:a", True)
        assert await first is ApprovalOutcome.APPROVED
        assert not second.done()
        assert manager.submit_approval("t1:memory:b", False)
        assert await second is ApprovalOutcome.REJECTED
    assert _events(dispatch, EVENT_TOOL_PERMISSION_SETTLED) == []


@pytest.mark.asyncio
async def test_leader_timeout_promotes_next_member_and_opens_its_mirror() -> None:
    manager = ToolPermissionManager()
    with _patched() as (dispatch, mirrors):
        leader = await _ask(manager, "t0:memory:a", timeout=0.05)
        follower = await _ask(manager, "t1:memory:b")
        assert await leader is ApprovalOutcome.TIMEOUT
        await _settle_loop()

        assert mirrors == ["t0:memory:a", "t1:memory:b"]
        promoted = _events(dispatch, EVENT_TOOL_PERMISSION_GROUP)[-1]
        assert (promoted["approval_id"], promoted["group_leader"], promoted["group_size"]) == ("t1:memory:b", True, 1)
        assert manager.groups.ended_reason("t0:memory:a") == ENDED_REASON_TIMEOUT

        assert manager.submit_approval("t1:memory:b", True)
        assert await follower is ApprovalOutcome.APPROVED


@pytest.mark.asyncio
async def test_cancelled_stream_only_removes_that_member() -> None:
    manager = ToolPermissionManager()
    with _patched():
        tasks = [await _ask(manager, f"t{i}:memory:c{i}") for i in range(3)]
        tasks[1].cancel()
        with pytest.raises(asyncio.CancelledError):
            await tasks[1]
        await _settle_loop()
        assert manager.groups.ended_reason("t1:memory:c1") == ENDED_REASON_STREAM_ENDED

        assert manager.submit_approval("t0:memory:c0", True)
        assert await tasks[0] is ApprovalOutcome.APPROVED
        assert await tasks[2] is ApprovalOutcome.APPROVED


@pytest.mark.asyncio
async def test_new_card_after_decision_starts_a_new_group() -> None:
    manager = ToolPermissionManager()
    with _patched() as (dispatch, _mirrors):
        first = await _ask(manager, "t0:memory:a")
        assert manager.submit_approval("t0:memory:a", True)
        await first
        second = await _ask(manager, "t1:memory:b")
        requests = _events(dispatch, "tool_permission_request")
        assert requests[0]["group_id"] != requests[1]["group_id"]
        assert requests[1]["group_leader"] is True
        manager.submit_approval("t1:memory:b", False)
        await second


@pytest.mark.asyncio
async def test_answer_after_card_left_reports_reason() -> None:
    manager = ToolPermissionManager()
    with _patched():
        assert await (await _ask(manager, "t0:memory:a", timeout=0.01)) is ApprovalOutcome.TIMEOUT

    assert manager.submit_approval("t0:memory:a", True) is False
    assert manager.groups.ended_reason("t0:memory:a") == ENDED_REASON_TIMEOUT


@pytest.mark.asyncio
async def test_non_memory_cards_carry_no_group_fields() -> None:
    manager = ToolPermissionManager()
    with _patched() as (dispatch, mirrors):
        task = asyncio.create_task(
            manager.request_approval_outcome("t0:shell:a", "shell_execute", {"command": "ls"}, config={"metadata": {}})
        )
        for _ in range(200):
            if "t0:shell:a" in manager._pending:
                break
            await asyncio.sleep(0)
        await asyncio.sleep(0)
        manager.submit_approval("t0:shell:a", True)
        assert await task is ApprovalOutcome.APPROVED
    event = _events(dispatch, "tool_permission_request")[0]
    assert "group_id" not in event
    assert mirrors == ["t0:shell:a"]


@pytest.mark.asyncio
async def test_tool_approval_route_reports_why_card_is_gone() -> None:
    from app.api.agent.contracts import ToolApprovalRequest
    from app.api.agent.hitl_routes import submit_tool_approval

    manager = ToolPermissionManager()
    manager.groups._remember("t0:memory:a", ENDED_REASON_STREAM_ENDED)
    with patch.object(tool_permissions, "permission_manager", manager):
        gone = await submit_tool_approval(ToolApprovalRequest(approval_id="t0:memory:a", approved=True))
        unknown = await submit_tool_approval(ToolApprovalRequest(approval_id="t9:memory:z", approved=True))

    assert gone == {"success": False, "code": APPROVAL_NOT_PENDING, "reason": ENDED_REASON_STREAM_ENDED}
    assert unknown["reason"] == ENDED_REASON_UNKNOWN


def test_group_events_reach_the_stream_in_main_and_subtree() -> None:
    from app.api.agent.stream_event_policy import PASSTHROUGH_CUSTOM_EVENTS, subtree_custom_frame

    for name in (EVENT_TOOL_PERMISSION_GROUP, EVENT_TOOL_PERMISSION_SETTLED):
        assert PASSTHROUGH_CUSTOM_EVENTS[name] == name
        frame = subtree_custom_frame(name, {"approval_id": "a"}, {"worker_id": "w1"}, {})
        assert frame is not None and "w1" in frame and name in frame


def test_reset_session_clears_groups() -> None:
    manager = ToolPermissionManager()
    manager.groups._ended["x"] = ENDED_REASON_TIMEOUT
    manager.reset_session()
    assert manager.groups.ended_reason("x") == ENDED_REASON_UNKNOWN
