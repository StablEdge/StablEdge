"""后台压缩登记表：熔断随轮清零、换入后本条流不再启动、退出时取消、取消时取走已完成任务的异常。"""

from __future__ import annotations

import asyncio

from app.agent.context.background_compact_constants import CompactDiscardReason
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX, CompactResult
from app.agent.context.compact_cut import take_snapshot
from app.agent.context.compact_registry import BackgroundCompactRegistry, CompactJob
from app.agent.context.config import MAX_CONSECUTIVE_COMPACT_FAILURES
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

MODEL = "model-a"
WINDOW = 20_000
CUT = 3


def _history() -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in (1, 2):
        messages += [
            AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {}, "id": f"call-{n}"}]),
            ToolMessage(content=f"result-{n}", tool_call_id=f"call-{n}", id=f"tool-{n}"),
        ]
    return messages


def _snapshot():
    return take_snapshot(_history(), CUT, model_id=MODEL, context_window=WINDOW)


def _ok_result() -> CompactResult:
    return CompactResult(
        summary_msg=HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "summary"),
        summary_text="summary",
        messages_compacted=CUT,
    )


async def _broken() -> CompactResult:
    raise ValueError("bad request")


def test_failures_reset_at_turn_end_like_the_sync_counter() -> None:
    """S3：后台熔断按轮计，流结束清零，下一轮重新给后台压缩机会。"""

    async def _scenario() -> None:
        registry = BackgroundCompactRegistry()
        snapshot = _snapshot()
        for _ in range(MAX_CONSECUTIVE_COMPACT_FAILURES):
            registry.start("ns", snapshot, _broken, owner="stream-1")
            await asyncio.sleep(0.01)
        assert registry.failure_count("ns") == MAX_CONSECUTIVE_COMPACT_FAILURES
        registry.end_turn("ns", "stream-1")
        assert registry.failure_count("ns") == 0

    asyncio.run(_scenario())


def test_restart_after_a_splice_waits_for_new_messages_in_the_same_stream() -> None:
    """V7-2：换入后同一条流可以再启动，但换入那一刻的历史（条数未变）挡住；流结束后清除标记。"""

    async def _scenario() -> None:
        registry = BackgroundCompactRegistry()
        snapshot = _snapshot()
        spliced_count = 4

        async def _runner() -> CompactResult:
            return _ok_result()

        job = registry.start("ns", snapshot, _runner, owner="stream-1")
        registry.confirm_anchor("ns", snapshot.compaction_id)
        await asyncio.sleep(0)
        assert registry.take_ready("ns") is job
        registry.mark_spliced(job, spliced_count)
        assert registry.spliced_this_turn("ns", "stream-1")
        assert registry.restart_blocked("ns", "stream-1", spliced_count)
        assert not registry.restart_blocked("ns", "stream-1", spliced_count + 2)
        assert not registry.restart_blocked("ns", "stream-2", spliced_count)
        # 登记表本身不再因换入拒绝启动：同一时刻最多一个任务仍由 _jobs 保证。
        second = registry.start("ns", snapshot, _runner, owner="stream-1")
        assert second is not None
        assert registry.start("ns", snapshot, _runner, owner="stream-1") is None
        await asyncio.wait({second.task}, timeout=1)
        registry.end_turn("ns", "stream-1")
        assert not registry.spliced_this_turn("ns", "stream-1")
        assert not registry.restart_blocked("ns", "stream-1", spliced_count)

    asyncio.run(_scenario())


def test_aclose_cancels_every_running_job() -> None:
    """S5：sidecar 退出时取消全部在途任务并清空登记。"""

    async def _scenario() -> None:
        registry = BackgroundCompactRegistry()
        snapshot = _snapshot()

        async def _forever() -> CompactResult:
            await asyncio.Event().wait()
            return _ok_result()

        jobs = [registry.start(ns, snapshot, _forever) for ns in ("a", "b")]
        await asyncio.sleep(0)
        await registry.aclose()
        assert all(job.task.cancelled() for job in jobs)
        assert registry.get("a") is None and registry.get("b") is None
        assert registry.take_discarded("a") is None

    asyncio.run(_scenario())


def test_cancel_retrieves_the_exception_of_a_finished_task() -> None:
    """S5：任务已失败但回调还没执行时被取消，异常已被取走，不报 "Task exception was never retrieved"。"""

    async def _scenario() -> CompactJob:
        registry = BackgroundCompactRegistry()
        # 模拟「任务已结束、done 回调尚未执行」：登记一个不挂回调的任务。
        job = CompactJob(namespace="ns", snapshot=_snapshot())
        job.task = asyncio.create_task(_broken())
        registry._jobs["ns"] = job
        await asyncio.wait({job.task})
        assert job.task._log_traceback
        assert registry.cancel("ns") is job
        assert job.discard_reason is CompactDiscardReason.CANCELLED
        return job

    job = asyncio.run(_scenario())
    assert job.task._log_traceback is False
