"""后台名额不超发（Q269）：判定可以直接开的派发当场预留名额，prepare 期间并行派发与排队的人都看得到。"""

from __future__ import annotations

import asyncio
import json
import unittest
from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.subagents import SubAgentRegistry, SubAgentSpec
from app.api.agent import cancel_state
from app.primitives.messages import AIMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_admission as admission
from app.tools import delegate_background as bg
from app.tools import delegate_background_launch as bg_launch
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_constants import (
    SUBAGENT_BACKGROUND_QUEUE_MAX_LENGTH,
    SUBAGENT_CAPABILITY_OPERABLE,
    SUBAGENT_MAX_BACKGROUND,
)
from app.tools.delegate_limits import subagent_concurrency
from app.tools.delegate_run import SubagentRun

THREAD = "thread-overcommit"
STREAM = "stream-overcommit"
MODEL_CONFIG = {"agent": "openai/main", "subagent": "anthropic/sub"}
QUEUED_ID = "queued"
SANDBOX_FAILURE = json.dumps({"error": {"code": "sandbox_failed", "message": "示例失败"}})


async def _until(predicate, describe: Callable[[], str] | None = None) -> None:
    for _ in range(300):
        if predicate():
            return
        await asyncio.sleep(0.01)
    detail = f"：{describe()}" if describe is not None else ""
    raise AssertionError(f"condition not reached{detail}")


class OvercommitTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        admission.reset_for_tests()
        bg.reset_for_tests()
        cancel_state._stream_cancel_events[STREAM] = asyncio.Event()
        self.tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))
        self.registry = SubAgentRegistry()
        self.registry.register(SubAgentSpec(name="general-purpose", description="通用子代理示例"))
        self.registry.register(
            SubAgentSpec(name="writer", description="可写子代理示例", capability=SUBAGENT_CAPABILITY_OPERABLE)
        )
        #: prepare（亮卡片）卡在这个 Event 上；排队的那个不卡。
        self.gate = asyncio.Event()
        #: 子图卡在这个 Event 上，模拟开跑后一直在跑。
        self.finish = asyncio.Event()
        #: 可写子代理的沙箱准备卡在这里，放开后返回失败。
        self.sandbox_gate = asyncio.Event()
        self.raising: set[str] = set()
        self.runs: dict[str, SubagentRun] = {}
        self.active = 0
        self.max_active = 0
        self.max_occupied = 0
        self._patch()
        self.monitor = asyncio.get_event_loop().create_task(self._monitor())

    async def asyncTearDown(self) -> None:
        self.monitor.cancel()
        self.finish.set()
        self.gate.set()
        self.sandbox_gate.set()
        for job in bg.jobs_of(THREAD):
            if job.task is not None and not job.task.done():
                job.task.cancel()
        await asyncio.sleep(0)

    def tearDown(self) -> None:
        current_stream_id.reset(self.tokens[1])
        current_thread_id.reset(self.tokens[0])
        cancel_state._stream_cancel_events.pop(STREAM, None)
        admission.reset_for_tests()
        bg.reset_for_tests()

    def _patch(self) -> None:
        case = self

        async def emit_spawned(run: SubagentRun) -> None:
            run.card_shown = True
            case.runs[run.worker_id] = run
            if run.worker_id == QUEUED_ID:
                return
            await case.gate.wait()
            if run.worker_id in case.raising:
                raise RuntimeError("示例 prepare 异常")

        async def open_sandbox(*_args: Any, **_kwargs: Any) -> str:
            await case.sandbox_gate.wait()
            return SANDBOX_FAILURE

        async def consume(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
            case.active += 1
            case.max_active = max(case.max_active, case.active)
            try:
                await case.finish.wait()
            finally:
                case.active -= 1
            return {"messages": [AIMessage(content="结论")], "iteration": 1}

        patches = [
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate_run.consume_subagent_events", new=consume),
            patch("app.tools.delegate_run.dispatch", new=AsyncMock()),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch("app.tools.delegate_run.steps.initial_state", new=AsyncMock(return_value={})),
            patch("app.tools.delegate_run.delegate_branch.register_activity", new=AsyncMock(return_value=True)),
            patch("app.tools.delegate_run.delegate_branch.unregister_activity", new=AsyncMock()),
            patch("app.tools.delegate_run._discard_browser_scope", new=AsyncMock()),
            patch("app.tools.delegate_run.delivery.finish_run", new=AsyncMock(return_value=None)),
            patch("app.tools.delegate._resolve_subagent_vision", new=AsyncMock(return_value=False)),
            patch.object(SubagentRun, "emit_spawned", new=emit_spawned),
            patch("app.tools.delegate.sandbox_open.open_with_progress", new=open_sandbox),
        ]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)
        self.tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())

    def _occupied(self) -> int:
        return bg_launch.occupied_count(THREAD)

    def _sample(self) -> None:
        self.max_occupied = max(self.max_occupied, self._occupied())
        self.max_active = max(self.max_active, self.active)

    async def _monitor(self) -> None:
        while True:
            self._sample()
            await asyncio.sleep(0)

    async def _dispatch(self, worker_id: str, name: str = "general-purpose") -> dict[str, Any]:
        config = {"metadata": {"tool_call_id": worker_id, "surface": "local", "model_config": MODEL_CONFIG}}
        args = {"name": name, "task": "调研", "wait": False}
        return json.loads(await self.tool.ainvoke(args, config=config))

    async def _fill_with_gated(self, count: int) -> list[asyncio.Task]:
        tasks = [asyncio.ensure_future(self._dispatch(f"w-{index}")) for index in range(count)]
        await _until(lambda: admission.background_reserved(THREAD) == count)
        return tasks

    def _queued_admitted(self) -> bool:
        job = bg._threads[THREAD].jobs.get(QUEUED_ID)
        return job is not None and job.holds_slot

    def _slot_snapshot(self) -> str:
        """排队的没补进来时的现场：名额怎么算的、排队任务停在哪个 await 上。"""
        job = bg._threads[THREAD].jobs.get(QUEUED_ID)
        where = None if job is None else (job.status, job.holds_slot, job.waiting_for, job.task)
        return (
            f"occupied={self._occupied()} reserved={admission.background_reserved(THREAD)} "
            f"running={bg.running_count(THREAD)} limit={subagent_concurrency()} "
            f"queue={admission.queue_length(THREAD, admission.KIND_BACKGROUND)} queued_job={where}"
        )

    async def _queue_one(self) -> None:
        result = await self._dispatch(QUEUED_ID)
        self.assertEqual(result["status"], "queued")
        await _until(lambda: admission.queue_length(THREAD, admission.KIND_BACKGROUND) == 1)

    def _assert_bounded(self) -> None:
        self._sample()
        self.assertLessEqual(self.max_occupied, SUBAGENT_MAX_BACKGROUND)
        self.assertLessEqual(self.max_active, SUBAGENT_MAX_BACKGROUND)

    async def test_parallel_dispatch_in_prepare_blocks_the_queue(self) -> None:
        """① 上限个并行派发卡在 prepare 时已占满名额；排队的任务这期间拿不到名额。"""
        tasks = await self._fill_with_gated(SUBAGENT_MAX_BACKGROUND)
        self.assertEqual(self._occupied(), SUBAGENT_MAX_BACKGROUND)
        await self._queue_one()
        # 叫醒排队的人：已登记的 running 还是 0，但预留已占满，它仍然拿不到名额。
        admission.slot_freed(THREAD)
        await asyncio.sleep(0.05)
        self.assertFalse(self._queued_admitted())
        self._assert_bounded()

        self.gate.set()
        results = await asyncio.gather(*tasks)
        self.assertEqual({item["status"] for item in results}, {bg.STATUS_RUNNING})
        # 预留全部转正，不双计。
        self.assertEqual(admission.background_reserved(THREAD), 0)
        self.assertEqual(bg.running_count(THREAD), SUBAGENT_MAX_BACKGROUND)
        await asyncio.sleep(0.05)
        self.assertFalse(self._queued_admitted())
        self._assert_bounded()

    async def test_twelve_concurrent_dispatches_never_exceed_the_limit(self) -> None:
        """同一对话并发 12 个后台派发：最多 6 个开跑，其余排队；放开前后总数都不超过 6。"""
        total = SUBAGENT_MAX_BACKGROUND * 2
        results = await asyncio.wait_for(
            asyncio.gather(*(self._dispatch(f"c-{index}") for index in range(total)), self._release_later()),
            timeout=5,
        )
        replies = results[:total]
        statuses = [item.get("status") for item in replies]
        self.assertEqual(statuses.count(bg.STATUS_RUNNING), SUBAGENT_MAX_BACKGROUND)
        self.assertEqual(
            statuses.count("queued"), min(total - SUBAGENT_MAX_BACKGROUND, SUBAGENT_BACKGROUND_QUEUE_MAX_LENGTH)
        )
        self._assert_bounded()
        await _until(lambda: self.active == SUBAGENT_MAX_BACKGROUND)
        self._assert_bounded()

        # 放开在跑的：排队的逐个补进来，总数一直不超过 6。
        self.finish.set()
        await _until(lambda: all(job.status != bg.STATUS_RUNNING for job in bg.jobs_of(THREAD)))
        self._assert_bounded()
        self.assertEqual(admission.background_reserved(THREAD), 0)

    async def _release_later(self) -> None:
        await _until(lambda: admission.background_reserved(THREAD) == SUBAGENT_MAX_BACKGROUND)
        await _until(lambda: admission.queue_length(THREAD, admission.KIND_BACKGROUND) > 0)
        await asyncio.sleep(0.05)
        self.assertEqual(self.active, 0)
        self._assert_bounded()
        self.gate.set()

    async def test_failed_prepare_returns_the_slot_to_the_queue(self) -> None:
        """② prepare 返回失败、抛异常后名额都还回去，下一个排队的补进来。"""
        tasks = await self._fill_with_gated(SUBAGENT_MAX_BACKGROUND - 1)
        failing = asyncio.ensure_future(self._dispatch("writer-fail", name="writer"))
        await _until(lambda: admission.background_reserved(THREAD) == SUBAGENT_MAX_BACKGROUND)
        self.raising.add("w-0")
        await self._queue_one()

        self.assertFalse(self._queued_admitted())
        # 返回失败：sandbox 准备失败，名额归还，排队的立刻补进来。
        self.sandbox_gate.set()
        self.assertEqual((await failing)["error"]["code"], "sandbox_failed")
        await _until(self._queued_admitted, self._slot_snapshot)
        self._assert_bounded()

        # 抛异常：名额同样归还（这里没有排队的了，名额数直接回落）。
        self.gate.set()
        outcomes = await asyncio.gather(*tasks, return_exceptions=True)
        self.assertIsInstance(outcomes[0], Exception)
        self.assertEqual(admission.background_reserved(THREAD), 0)
        self.assertEqual(bg.running_count(THREAD), SUBAGENT_MAX_BACKGROUND - 1)
        self._assert_bounded()

    async def test_cancel_during_prepare_returns_the_slot_once(self) -> None:
        """③ prepare 途中 task.cancel() 归还名额；再调一次归还名额数不变（幂等）。"""
        tasks = await self._fill_with_gated(SUBAGENT_MAX_BACKGROUND)
        await self._queue_one()
        tasks[0].cancel()
        with self.assertRaises(asyncio.CancelledError):
            await tasks[0]
        await _until(self._queued_admitted)
        occupied = self._occupied()
        self.assertEqual(occupied, SUBAGENT_MAX_BACKGROUND)

        cancelled = self.runs["w-0"]
        self.assertFalse(cancelled.background_reserved)
        cancelled.release_background_slot()
        admission.release_background(THREAD, "w-0")
        self.assertEqual(self._occupied(), occupied)
        self._assert_bounded()

    async def test_queued_launch_error_returns_the_reservation(self) -> None:
        """等 direct 名额的排队派发登记时同步抛异常：异常外抛，判定时的预留归还。"""
        self.assertIsNone(admission.claim_direct(THREAD))
        config = {"metadata": {"tool_call_id": "direct-late", "surface": "local", "model_config": MODEL_CONFIG}}
        args = {"name": "writer", "task": "改动", "wait": False, "workspace": "direct", "instance_id": "writer"}
        failing = MagicMock(side_effect=RuntimeError("示例登记失败"))
        with patch("app.tools.delegate.delegate_queue.launch_queued", new=failing):
            with self.assertRaises(RuntimeError):
                await self.tool.ainvoke(args, config=config)
        failing.assert_called_once()
        self.assertEqual(admission.background_reserved(THREAD), 0)
        admission.release_direct(THREAD)


if __name__ == "__main__":
    unittest.main()
