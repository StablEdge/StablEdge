"""按对话查询运行态：主轮、子代理、后台等待、等用户作答的计数与按对话隔离。"""

from __future__ import annotations

import asyncio
import contextvars
from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio

from app.agent.services import tool_permissions
from app.agent.services.thread_runtime_constants import META_PARENT_THREAD_ID
from app.agent.services.thread_runtime_state import ThreadRuntimeSnapshot, WaitingUser, thread_runtime_snapshot
from app.agent.services.tool_permissions import ToolPermissionManager
from app.api.agent import cancel_state
from app.runtime.context import current_thread_id
from app.tools import ask_user_tool, delegate_cancel
from app.tools import delegate_background as bg

THREAD = "thread-status"
OTHER = "thread-other"
STREAM = "stream-status"
SUB_NAMESPACE = "subagent-ns-1"
ANSWER = '{"answers":[{"question_id":"q1","selected":["好"],"free_text":""}]}'
QUESTION = [{"id": "q1", "question": "继续？", "options": [{"label": "好"}], "allow_multiple": False}]


@pytest_asyncio.fixture(autouse=True)
async def _clean() -> AsyncIterator[None]:
    bg.reset_for_tests()
    ask_user_tool._pending.clear()
    tool_permissions.permission_manager._pending.clear()
    yield
    for task in list(delegate_cancel._running.values()):
        task.cancel()
    delegate_cancel._running.clear()
    bg.reset_for_tests()
    ask_user_tool._pending.clear()
    tool_permissions.permission_manager._pending.clear()


def _job(thread_id: str, worker_id: str, kind: str = bg.KIND_SUBAGENT) -> bg.BackgroundJob:
    return bg.BackgroundJob(
        thread_id, worker_id, "researcher", "调研", STREAM, kind=kind, shell_id=f"target-{worker_id}"
    )


async def _idle_task() -> asyncio.Task:
    return asyncio.create_task(asyncio.Event().wait())


def test_idle_thread_is_all_zero() -> None:
    snapshot = thread_runtime_snapshot(THREAD)

    assert snapshot == ThreadRuntimeSnapshot()
    assert snapshot.to_dict() == {
        "turn_running": False,
        "subagents": 0,
        "terminals": 0,
        "ci_waits": 0,
        "waiting_user": {"ask_user": 0, "approval": 0},
    }
    assert snapshot.waiting_user.total == 0


@pytest.mark.asyncio
async def test_registered_stream_marks_turn_running() -> None:
    event = await cancel_state._register_stream_cancel(THREAD, STREAM)
    try:
        assert thread_runtime_snapshot(THREAD).turn_running is True
        assert thread_runtime_snapshot(OTHER).turn_running is False
    finally:
        await cancel_state._unregister_stream_cancel(THREAD, event, STREAM)
    assert thread_runtime_snapshot(THREAD).turn_running is False


@pytest.mark.asyncio
async def test_background_kinds_are_counted_per_thread() -> None:
    bg.register(_job(THREAD, "w-sub"))
    bg.register(_job(THREAD, "w-term", bg.KIND_TERMINAL))
    bg.register(_job(THREAD, "w-term-2", bg.KIND_TERMINAL))
    bg.register(_job(THREAD, "w-ci", bg.KIND_CI))
    bg.register(_job(OTHER, "w-other", bg.KIND_SUBAGENT))
    bg.register(_job(OTHER, "w-other-term", bg.KIND_TERMINAL))

    snapshot = thread_runtime_snapshot(THREAD)

    assert (snapshot.subagents, snapshot.terminals, snapshot.ci_waits) == (1, 2, 1)
    other = thread_runtime_snapshot(OTHER)
    assert (other.subagents, other.terminals, other.ci_waits) == (1, 1, 0)


@pytest.mark.asyncio
async def test_finished_or_withdrawn_jobs_drop_back_to_zero() -> None:
    bg.register(_job(THREAD, "w-sub"))
    bg.register(_job(THREAD, "w-term", bg.KIND_TERMINAL))
    bg.register(_job(THREAD, "w-ci", bg.KIND_CI))

    bg.finish(THREAD, "w-sub", bg.STATUS_DONE, "完成")
    bg.finish(THREAD, "w-term", bg.STATUS_TIMEOUT, "仍在运行")
    assert bg.withdraw(THREAD, "w-ci")

    snapshot = thread_runtime_snapshot(THREAD)
    assert (snapshot.subagents, snapshot.terminals, snapshot.ci_waits) == (0, 0, 0)


@pytest.mark.asyncio
async def test_running_workers_and_background_jobs_are_not_double_counted() -> None:
    sync_task = await _idle_task()
    background_task = await _idle_task()
    terminal_task = await _idle_task()
    # 同步子代理只在 running_workers；后台子代理两边都有；终端后台等待的 task 也登记在 running_workers。
    delegate_cancel.register_subagent_task(THREAD, "w-sync", sync_task)
    delegate_cancel.register_subagent_task(THREAD, "w-bg", background_task)
    bg.register(_job(THREAD, "w-bg"))
    delegate_cancel.register_subagent_task(THREAD, "w-term", terminal_task)
    bg.register(_job(THREAD, "w-term", bg.KIND_TERMINAL))
    # 后台子代理还在准备沙箱，子图 task 未起：只在后台登记里。
    bg.register(_job(THREAD, "w-preparing"))

    snapshot = thread_runtime_snapshot(THREAD)

    assert snapshot.subagents == 3
    assert snapshot.terminals == 1
    assert thread_runtime_snapshot(OTHER).subagents == 0

    for worker_id, task in (("w-sync", sync_task), ("w-bg", background_task), ("w-term", terminal_task)):
        task.cancel()
        delegate_cancel.unregister_subagent_task(THREAD, worker_id, task)
    bg.finish(THREAD, "w-bg", bg.STATUS_CANCELLED, "")
    bg.finish(THREAD, "w-term", bg.STATUS_CANCELLED, "")
    bg.finish(THREAD, "w-preparing", bg.STATUS_CANCELLED, "")
    assert thread_runtime_snapshot(THREAD).subagents == 0


async def _ask(thread_id: str | None) -> asyncio.Task:
    context = contextvars.copy_context()
    context.run(current_thread_id.set, thread_id)
    task = asyncio.create_task(ask_user_tool.dispatch_and_wait("qid-" + str(thread_id), QUESTION), context=context)
    await asyncio.sleep(0)
    return task


@pytest.mark.asyncio
async def test_ask_user_pending_is_counted_and_cleared_on_answer() -> None:
    with patch.object(ask_user_tool, "dispatch", new=AsyncMock()):
        task = await _ask(THREAD)
        assert thread_runtime_snapshot(THREAD).waiting_user == WaitingUser(ask_user=1)
        assert thread_runtime_snapshot(OTHER).waiting_user.ask_user == 0

        assert ask_user_tool.submit_answer("qid-" + THREAD, ANSWER)
        assert await task == ANSWER
    assert thread_runtime_snapshot(THREAD).waiting_user.ask_user == 0


@pytest.mark.asyncio
async def test_ask_user_pending_is_cleared_on_timeout() -> None:
    with (
        patch.object(ask_user_tool, "dispatch", new=AsyncMock()),
        patch.object(ask_user_tool, "ANSWER_TIMEOUT_SECONDS", 0.01),
    ):
        task = await _ask(THREAD)
        assert ask_user_tool.pending_questions(THREAD) == 1
        assert await task is None
    assert thread_runtime_snapshot(THREAD).waiting_user.ask_user == 0


@pytest.mark.asyncio
async def test_subagent_ask_user_counts_toward_parent_thread() -> None:
    """子图跑在 ``copy_context()`` 出来的 task 里，``current_thread_id`` 仍是父对话：卡片记在父对话名下。"""
    with patch.object(ask_user_tool, "dispatch", new=AsyncMock()):
        token = current_thread_id.set(THREAD)
        try:
            child = contextvars.copy_context()
            task = asyncio.create_task(ask_user_tool.dispatch_and_wait("qid-sub", QUESTION), context=child)
            await asyncio.sleep(0)
        finally:
            current_thread_id.reset(token)

        assert thread_runtime_snapshot(THREAD).waiting_user.ask_user == 1
        assert thread_runtime_snapshot(SUB_NAMESPACE).waiting_user.ask_user == 0
        assert ask_user_tool.submit_answer("qid-sub", ANSWER)
        await task
    assert thread_runtime_snapshot(THREAD).waiting_user.ask_user == 0


async def _request(manager: ToolPermissionManager, approval_id: str, metadata: dict) -> asyncio.Task:
    task = asyncio.create_task(
        manager.request_approval(approval_id, "shell", {"command": "ls"}, config={"metadata": metadata})
    )
    await asyncio.sleep(0)
    return task


@pytest.mark.asyncio
async def test_approval_pending_is_counted_by_scope_key() -> None:
    manager = tool_permissions.permission_manager
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        first = await _request(manager, f"{THREAD}:shell:c1", {})
        second = await _request(manager, f"{THREAD}:shell:c2", {})
        other = await _request(manager, f"{OTHER}:shell:c3", {})

        assert thread_runtime_snapshot(THREAD).waiting_user == WaitingUser(approval=2)
        assert manager.pending_count(OTHER) == 1

        assert manager.submit_approval(f"{THREAD}:shell:c1", approved=True)
        assert manager.submit_approval(f"{THREAD}:shell:c2", approved=False)
        assert manager.submit_approval(f"{OTHER}:shell:c3", approved=True)
        assert [await first, await second, await other] == [True, False, True]
    assert thread_runtime_snapshot(THREAD).waiting_user.approval == 0


@pytest.mark.asyncio
async def test_subagent_approval_counts_toward_parent_thread() -> None:
    """子图的审批 id 以 ``subagent-<ns>`` 为前缀，但卡片显示在父对话里：按 ``parent_thread_id`` 归属。"""
    manager = tool_permissions.permission_manager
    approval_id = f"{SUB_NAMESPACE}:shell:c1"
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task = await _request(manager, approval_id, {META_PARENT_THREAD_ID: THREAD})

        assert thread_runtime_snapshot(THREAD).waiting_user.approval == 1
        assert manager.pending_count(SUB_NAMESPACE) == 0
        assert manager.submit_approval(approval_id, approved=True)
        assert await task is True
    assert thread_runtime_snapshot(THREAD).waiting_user.approval == 0


@pytest.mark.asyncio
async def test_approval_timeout_clears_pending() -> None:
    manager = ToolPermissionManager()
    with patch.object(tool_permissions, "dispatch", new=AsyncMock()):
        task = asyncio.create_task(
            manager.request_approval_outcome(
                f"{THREAD}:shell:c1", "shell", {}, config={"metadata": {}}, timeout_seconds=0.01
            )
        )
        await asyncio.sleep(0)
        assert manager.pending_count(THREAD) == 1
        assert await task is tool_permissions.ApprovalOutcome.TIMEOUT
    assert manager.pending_count(THREAD) == 0
