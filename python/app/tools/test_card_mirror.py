"""确认卡只读镜像：五种结局、只入队不阻塞、镜像失败不影响放行、适用范围（含 Team 成员）；摘要白名单见 test_card_mirror_summary.py。"""

from __future__ import annotations

import asyncio
import json
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.agent.services import tool_permissions
from app.agent.services.tool_permissions import ApprovalOutcome, ToolPermissionManager
from app.agent.services.unattended_policy import META_UNATTENDED
from app.agent.team.member_scope import member_scope
from app.runtime.context import current_thread_id, current_turn_id
from app.tools import card_mirror, card_mirror_queue
from app.tools.card_mirror_constants import (
    CARD_KIND_CONFIRM,
    OUTCOME_APPROVED,
    OUTCOME_REJECTED,
    PHASE_OPEN,
    PHASE_SETTLED,
    SOURCE_KIND_AGENT_CONFIRM,
    VOID_REASON_CARD_CANCELLED,
    VOID_REASON_CARD_TIMEOUT,
    VOID_REASON_TURN_INTERRUPTED,
)
from app.tools.question_constants import QUESTION_ELIGIBLE_KEY

ELIGIBLE = {QUESTION_ELIGIBLE_KEY: True}
APPROVAL_ID = "thread-a:shell_execute:call-1"
TOOL_INPUT = {"command": "echo TOP-SECRET-VALUE", "action_name": "跑一下构建脚本"}


@pytest.fixture(autouse=True)
def main_turn():
    thread = current_thread_id.set("thread-a")
    turn = current_turn_id.set("turn-assistant-7")
    yield
    current_turn_id.reset(turn)
    current_thread_id.reset(thread)


@pytest.fixture
def mirrored() -> list[dict[str, Any]]:
    """`question_card_mirror` 收到的快照（按到达顺序）。"""
    return []


@pytest.fixture
def proxy(mirrored: list[dict[str, Any]]):
    async def record(payload: dict[str, Any]) -> dict[str, Any]:
        mirrored.append(payload)
        return {"ok": True, "queued": True}

    gateway = MagicMock(spec=["question_card_mirror"])
    gateway.question_card_mirror = AsyncMock(side_effect=record)
    with patch("app.tools.question_gateway._proxy", return_value=gateway):
        yield gateway


async def _request(manager: ToolPermissionManager, metadata: dict[str, Any], **kwargs: Any) -> asyncio.Task:
    task = asyncio.create_task(
        manager.request_approval_outcome(
            APPROVAL_ID, "shell_execute", dict(TOOL_INPUT), config={"metadata": metadata}, **kwargs
        )
    )
    for _ in range(20):
        if APPROVAL_ID in manager._pending:
            break
        await asyncio.sleep(0)
    return task


@pytest.mark.asyncio
@pytest.mark.usefixtures("proxy")
@pytest.mark.parametrize(
    ("approved", "outcome", "expected"),
    [(True, ApprovalOutcome.APPROVED, OUTCOME_APPROVED), (False, ApprovalOutcome.REJECTED, OUTCOME_REJECTED)],
)
async def test_answered_confirm_card_settles_with_its_outcome(mirrored, approved, outcome, expected) -> None:
    manager = ToolPermissionManager()
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task = await _request(manager, ELIGIBLE)
        assert manager.submit_approval(APPROVAL_ID, approved)
        assert await task is outcome
        await card_mirror_queue.drain()
    opened, settled = mirrored
    assert opened == {
        "card_id": APPROVAL_ID,
        "card_kind": CARD_KIND_CONFIRM,
        "source_kind": SOURCE_KIND_AGENT_CONFIRM,
        "title": "shell_execute",
        "summary": "跑一下构建脚本",
        "from_thread_id": "thread-a",
        "turn_id": "turn-assistant-7",
        "phase": PHASE_OPEN,
        "at_ms": opened["at_ms"],
    }
    assert settled["phase"] == PHASE_SETTLED and settled["outcome"] == expected and "void_reason" not in settled
    assert settled["card_id"] == APPROVAL_ID and settled["at_ms"] >= opened["at_ms"]


@pytest.mark.asyncio
@pytest.mark.usefixtures("proxy")
async def test_timed_out_confirm_card_is_voided(mirrored) -> None:
    manager = ToolPermissionManager()
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task = await _request(manager, ELIGIBLE, timeout_seconds=0.01)
        assert await task is ApprovalOutcome.TIMEOUT
        await card_mirror_queue.drain()
    assert mirrored[-1]["void_reason"] == VOID_REASON_CARD_TIMEOUT and "outcome" not in mirrored[-1]


@pytest.mark.asyncio
@pytest.mark.usefixtures("proxy")
async def test_cancelled_wait_is_voided_and_cancellation_propagates(mirrored) -> None:
    manager = ToolPermissionManager()
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task = await _request(manager, ELIGIBLE)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        await card_mirror_queue.drain()
    assert [m["phase"] for m in mirrored] == [PHASE_OPEN, PHASE_SETTLED]
    assert mirrored[-1]["void_reason"] == VOID_REASON_TURN_INTERRUPTED
    assert APPROVAL_ID not in manager._pending


@pytest.mark.asyncio
@pytest.mark.usefixtures("proxy")
async def test_failed_dispatch_is_voided_and_error_propagates(mirrored) -> None:
    manager = ToolPermissionManager()
    dispatch = AsyncMock(side_effect=RuntimeError("sse closed"))
    with patch.object(tool_permissions, "dispatch", new=dispatch), pytest.raises(RuntimeError):
        await manager.request_approval_outcome(APPROVAL_ID, "shell_execute", TOOL_INPUT, config={"metadata": ELIGIBLE})
    await card_mirror_queue.drain()
    assert mirrored[-1]["void_reason"] == VOID_REASON_CARD_CANCELLED


@pytest.mark.asyncio
async def test_card_pops_while_mirror_gateway_hangs(mirrored) -> None:
    """只入队不等：网关卡住时确认卡照常弹出、照常放行。"""
    gate = asyncio.Event()

    async def hang(payload: dict[str, Any]) -> dict[str, Any]:
        await gate.wait()
        mirrored.append(payload)
        return {"ok": True, "queued": True}

    gateway = MagicMock(spec=["question_card_mirror"])
    gateway.question_card_mirror = hang
    manager = ToolPermissionManager()
    dispatch = AsyncMock()
    with (
        patch("app.tools.question_gateway._proxy", return_value=gateway),
        patch.object(tool_permissions, "dispatch", new=dispatch),
    ):
        task = await _request(manager, ELIGIBLE)
        dispatch.assert_awaited_once()
        assert manager.submit_approval(APPROVAL_ID, True)
        assert await task is ApprovalOutcome.APPROVED
        assert mirrored == []
        gate.set()
        await card_mirror_queue.drain()
    assert [m["phase"] for m in mirrored] == [PHASE_OPEN, PHASE_SETTLED]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "gateway",
    [
        MagicMock(spec=[]),
        MagicMock(spec=["question_card_mirror"], question_card_mirror=AsyncMock(side_effect=RuntimeError("down"))),
        MagicMock(
            spec=["question_card_mirror"],
            question_card_mirror=AsyncMock(return_value={"ok": False, "error": {"code": "QUESTION_ARGUMENT_INVALID"}}),
        ),
    ],
)
async def test_mirror_failure_never_changes_the_outcome(gateway: MagicMock) -> None:
    manager = ToolPermissionManager()
    with (
        patch("app.tools.question_gateway._proxy", return_value=gateway),
        patch.object(tool_permissions, "dispatch", new=AsyncMock()),
    ):
        task = await _request(manager, ELIGIBLE)
        assert manager.submit_approval(APPROVAL_ID, True)
        assert await task is ApprovalOutcome.APPROVED
        await card_mirror_queue.drain()


@pytest.mark.asyncio
@pytest.mark.usefixtures("proxy")
async def test_broken_summary_skips_the_mirror_but_not_the_card(mirrored, monkeypatch) -> None:
    monkeypatch.setattr(card_mirror, "confirm_summary", MagicMock(side_effect=ValueError("bad input")))
    manager = ToolPermissionManager()
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task = await _request(manager, ELIGIBLE)
        assert manager.submit_approval(APPROVAL_ID, False)
        assert await task is ApprovalOutcome.REJECTED
        await card_mirror_queue.drain()
    assert mirrored == []


@pytest.mark.asyncio
@pytest.mark.usefixtures("proxy")
async def test_session_approved_and_unattended_calls_pop_no_card_and_no_mirror(mirrored) -> None:
    manager = ToolPermissionManager()
    manager.add_session_approval("thread-a", "shell_execute")
    assert await manager.request_approval_outcome(
        APPROVAL_ID, "shell_execute", TOOL_INPUT, config={"metadata": ELIGIBLE}
    )
    unattended = {**ELIGIBLE, META_UNATTENDED: True}
    await ToolPermissionManager().request_approval_outcome(
        APPROVAL_ID, "shell_execute", TOOL_INPUT, config={"metadata": unattended}
    )
    await card_mirror_queue.drain()
    assert mirrored == []


@pytest.mark.parametrize(
    ("metadata", "expected"),
    [
        ({}, False),
        (ELIGIBLE, True),
        ({**ELIGIBLE, META_UNATTENDED: True}, False),
        ({**ELIGIBLE, "parent_thread_id": "thread-p"}, False),
        ({**ELIGIBLE, "subagent_worker_id": "w-1"}, False),
    ],
)
def test_eligibility(metadata: dict[str, Any], expected: bool) -> None:
    assert card_mirror.eligible(metadata) is expected


def test_team_member_cards_are_mirrored_into_the_office_conversation() -> None:
    """Team 成员跑在办公室对话里：不看本轮 question_eligible，也不因 parent_thread_id 排除。"""
    metadata = {"parent_thread_id": "thread-a", "subagent_label": "设计师"}
    assert not card_mirror.eligible(metadata)
    with member_scope("设计师", "thread-a"):
        assert card_mirror.eligible(metadata)
        assert not card_mirror.eligible({**metadata, META_UNATTENDED: True})
    with member_scope("设计师", "thread-other"):
        assert not card_mirror.eligible(metadata), "别的对话的成员身份残留不算"


@pytest.mark.asyncio
@pytest.mark.usefixtures("proxy")
async def test_snapshot_never_carries_tool_arguments(mirrored) -> None:
    manager = ToolPermissionManager()
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task = await _request(manager, ELIGIBLE)
        manager.submit_approval(APPROVAL_ID, True)
        await task
        await card_mirror_queue.drain()
    assert mirrored and all("TOP-SECRET-VALUE" not in json.dumps(m, ensure_ascii=False) for m in mirrored)
