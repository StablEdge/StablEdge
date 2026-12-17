"""排队派发（#26）：direct 名额与后台名额满时排队、轮到了自动开始、可取消、超时报原错误码；租约重试。"""

from __future__ import annotations

import asyncio
import json
import unittest
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import httpx

from app.agent.subagents import SubAgentRegistry, SubAgentSpec
from app.api.agent import cancel_state
from app.primitives.messages import AIMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_admission as admission
from app.tools import delegate_background as bg
from app.tools import delegate_dialog, delegate_lease, delegate_queue
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_cancel import SUBAGENT_CANCELLED_MESSAGE, cancel_subagent
from app.tools.delegate_constants import (
    SUBAGENT_CAPABILITY_OPERABLE,
    SUBAGENT_LEASE_BUSY_TEXT,
    SUBAGENT_LEASE_RETRIES,
    SUBAGENT_MAX_BACKGROUND,
    SUBAGENT_WAITING_FOR_BACKGROUND,
    SUBAGENT_WAITING_FOR_DIRECT,
)
from app.tools.delegate_overrides import FAST_WRITER_NOTE

THREAD = "thread-queue"
STREAM = "stream-queue"
SHORT_WAIT = 0.05
MODEL_CONFIG = {"agent": "openai/main", "subagent": "anthropic/sub"}


class _FakeRun:
    """排队流程用到的 SubagentRun 字段。"""

    def __init__(self, worker_id: str, *, background: bool = False) -> None:
        self.parent_thread_id = THREAD
        self.worker_id = worker_id
        self.spawn_key = STREAM
        self.background = background
        self.turn_cancel: asyncio.Event | None = None
        self.display_title = "示例任务"
        self.name = "operator"
        self.sub_model = "m"
        self.card_shown = False
        self.direct = False
        self.events: list[tuple[str, dict[str, Any]]] = []
        #: 设上后外发 running 时卡在这里：模拟「已占到名额、还在 await」时整轮被取消。
        self.hold_running: asyncio.Event | None = None

    def release_direct(self) -> None:
        if self.direct:
            self.direct = False
            admission.release_direct(self.parent_thread_id)

    async def emit(self, event_name: str, data: dict, sse_type: str | None = None) -> None:
        self.events.append((event_name, data))

    async def emit_spawned(self) -> None:
        self.card_shown = True
        await self.emit("worker_spawned", {"worker_id": self.worker_id})

    async def _emit_state(self, phase: str, fields: dict[str, Any]) -> None:
        await self.emit("worker_state", {"phase": phase, **fields})
        if phase == "running" and self.hold_running is not None:
            await self.hold_running.wait()

    def phases(self) -> list[str]:
        return [data["phase"] for name, data in self.events if name == "worker_state"]

    def done(self) -> dict[str, Any]:
        return next(data for name, data in self.events if name == "worker_done")


async def _until(predicate) -> None:
    for _ in range(200):
        if predicate():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("condition not reached")


class _QueueCase(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        admission.reset_for_tests()
        bg.reset_for_tests()
        self.cancel_event = asyncio.Event()
        cancel_state._stream_cancel_events[STREAM] = self.cancel_event

    def tearDown(self) -> None:
        cancel_state._stream_cancel_events.pop(STREAM, None)
        admission.reset_for_tests()
        bg.reset_for_tests()


class DirectQueueTests(_QueueCase):
    async def test_queued_direct_starts_when_the_previous_one_finishes(self) -> None:
        self.assertIsNone(admission.claim_direct(THREAD))
        run = _FakeRun("w2")
        waiting = asyncio.create_task(delegate_queue.wait_direct(run))
        await _until(lambda: "queued" in run.phases())
        queued = next(data for name, data in run.events if name == "worker_state")
        self.assertEqual((queued["position"], queued["waiting_for"]), (1, SUBAGENT_WAITING_FOR_DIRECT))
        # 有人在排队时新来的不能插队。
        self.assertIsNotNone(admission.claim_direct(THREAD))

        admission.release_direct(THREAD)
        self.assertIsNone(await waiting)
        self.assertEqual(run.phases(), ["queued", "running"])
        self.assertFalse(admission.direct_available(THREAD))
        self.assertEqual(admission.queue_length(THREAD, admission.KIND_DIRECT), 0)
        admission.release_direct(THREAD)

    async def test_user_can_cancel_a_queued_direct_run(self) -> None:
        self.assertIsNone(admission.claim_direct(THREAD))
        run = _FakeRun("w2")
        waiting = asyncio.create_task(delegate_queue.wait_direct(run))
        await _until(lambda: "queued" in run.phases())

        self.assertEqual(cancel_subagent(THREAD, "w2"), "cancelled")
        self.assertEqual(await waiting, SUBAGENT_CANCELLED_MESSAGE)
        self.assertTrue(run.done()["cancelled"])
        self.assertEqual(admission.queue_length(THREAD, admission.KIND_DIRECT), 0)
        admission.release_direct(THREAD)

    async def test_turn_interrupt_withdraws_a_queued_direct_run(self) -> None:
        self.assertIsNone(admission.claim_direct(THREAD))
        run = _FakeRun("w2")
        waiting = asyncio.create_task(delegate_queue.wait_direct(run))
        await _until(lambda: "queued" in run.phases())

        self.cancel_event.set()
        self.assertEqual(await waiting, SUBAGENT_CANCELLED_MESSAGE)
        admission.release_direct(THREAD)
        # 撤掉的任务不会在名额让出后自己跑起来。
        self.assertTrue(admission.direct_available(THREAD))

    async def test_timeout_reports_the_original_direct_busy(self) -> None:
        self.assertIsNone(admission.claim_direct(THREAD))
        run = _FakeRun("w2")
        with patch.object(delegate_queue, "SUBAGENT_DIRECT_QUEUE_MAX_WAIT_SECONDS", SHORT_WAIT):
            result = await delegate_queue.wait_direct(run)
        self.assertEqual(result, admission.direct_busy_error())
        self.assertEqual(json.loads(result)["error"]["code"], admission.DIRECT_BUSY)
        self.assertFalse(run.done()["cancelled"])
        admission.release_direct(THREAD)
        self.assertTrue(admission.direct_available(THREAD))

    async def test_cancel_after_claiming_releases_the_slot_for_the_next_direct(self) -> None:
        self.assertIsNone(admission.claim_direct(THREAD))
        run = _FakeRun("w2", background=True)
        run.hold_running = asyncio.Event()
        waiting = asyncio.create_task(delegate_queue.wait_direct(run))
        await _until(lambda: "queued" in run.phases())
        admission.release_direct(THREAD)
        # 名额已被排队的 run 占住，它卡在外发 running 的 await 上。
        await _until(lambda: "running" in run.phases())
        self.assertTrue(run.direct)
        self.assertFalse(admission.direct_available(THREAD))

        waiting.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await waiting
        # 取消之后立刻再派一个 direct，直接拿到名额，不用排队。
        self.assertFalse(run.direct)
        self.assertIsNone(admission.claim_direct(THREAD))
        admission.release_direct(THREAD)


class _FakeOperator(_FakeRun):
    """``acquire_instance`` 还要用到的实例字段。"""

    def __init__(self, worker_id: str, *, background: bool) -> None:
        super().__init__(worker_id, background=background)
        self.instance_id = "writer"
        self.instance_thread_id = "subagent-writer"
        self.project_fingerprint = ""
        self.spec = SubAgentSpec(name="operator", description="可写", capability=SUBAGENT_CAPABILITY_OPERABLE)
        self.store = MagicMock()
        self.store.acquire = AsyncMock(return_value={"revision": 0})
        self.acquired: dict[str, Any] = {}
        self.restored_state: dict[str, Any] = {}


class DirectAcquireTests(_QueueCase):
    async def test_sync_direct_returns_direct_busy_at_once(self) -> None:
        self.assertIsNone(admission.claim_direct(THREAD))
        run = _FakeOperator("sync", background=False)
        result = await asyncio.wait_for(delegate_dialog.acquire_instance(run, queue=True), SHORT_WAIT)
        self.assertEqual(json.loads(result)["error"]["code"], admission.DIRECT_BUSY)
        # 没有排队、没有亮卡片，也没去取租约。
        self.assertEqual(run.events, [])
        self.assertEqual(admission.queue_length(THREAD, admission.KIND_DIRECT), 0)
        run.store.acquire.assert_not_awaited()
        admission.release_direct(THREAD)

    async def test_background_direct_still_queues(self) -> None:
        self.assertIsNone(admission.claim_direct(THREAD))
        run = _FakeOperator("bg", background=True)
        acquiring = asyncio.create_task(delegate_dialog.acquire_instance(run, queue=True))
        await _until(lambda: "queued" in run.phases())
        self.assertFalse(acquiring.done())
        admission.release_direct(THREAD)
        self.assertIsNone(await acquiring)
        self.assertTrue(run.direct)
        run.store.acquire.assert_awaited_once()
        run.release_direct()
        self.assertTrue(admission.direct_available(THREAD))

    def _cancelled_done(self, run: _FakeRun) -> list[dict[str, Any]]:
        return [data for name, data in run.events if name == "worker_done" and data["cancelled"]]

    async def test_turn_cancel_closes_a_queued_background_direct_card_once(self) -> None:
        self.assertIsNone(admission.claim_direct(THREAD))
        run = _FakeOperator("bg", background=True)

        async def start() -> tuple[str, str]:
            failure = await delegate_dialog.acquire_instance(run, queue=True)
            return failure or "", bg.STATUS_ERROR

        delegate_queue.launch_queued(run, start, SUBAGENT_WAITING_FOR_DIRECT)
        job = bg._threads[THREAD].jobs["bg"]
        await _until(lambda: "queued" in run.phases())
        self.cancel_event.set()
        await job.task
        self.assertEqual(len(self._cancelled_done(run)), 1)
        self.assertEqual(len([name for name, _ in run.events if name == "worker_done"]), 1)
        self.assertFalse(run.direct)
        admission.release_direct(THREAD)
        self.assertTrue(admission.direct_available(THREAD))

    async def test_turn_cancel_closes_a_card_waiting_for_a_background_slot_once(self) -> None:
        for index in range(SUBAGENT_MAX_BACKGROUND):
            bg.register(bg.BackgroundJob(THREAD, f"busy-{index}", "researcher", "调研", STREAM))
        run = _FakeRun("late", background=True)
        delegate_queue.launch_queued(run, AsyncMock(), SUBAGENT_WAITING_FOR_BACKGROUND)
        job = bg._threads[THREAD].jobs["late"]
        await _until(lambda: "queued" in run.phases())
        self.cancel_event.set()
        await job.task
        self.assertEqual(len(self._cancelled_done(run)), 1)
        self.assertEqual(len([name for name, _ in run.events if name == "worker_done"]), 1)


class BackgroundQueueTests(_QueueCase):
    def setUp(self) -> None:
        super().setUp()
        self.registry = SubAgentRegistry()
        self.registry.register(SubAgentSpec(name="general-purpose", description="通用子代理示例"))
        self.registry.register(
            SubAgentSpec(name="writer", description="可写子代理示例", capability=SUBAGENT_CAPABILITY_OPERABLE)
        )
        self.tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))
        for index in range(SUBAGENT_MAX_BACKGROUND):
            bg.register(bg.BackgroundJob(THREAD, f"busy-{index}", "researcher", "调研", STREAM))

    def tearDown(self) -> None:
        current_stream_id.reset(self.tokens[1])
        current_thread_id.reset(self.tokens[0])
        super().tearDown()

    async def _dispatch(self, consume, worker_id: str = "late", **extra: Any) -> dict[str, Any]:
        self.patches = [
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate_run.consume_subagent_events", new=consume),
            patch("app.tools.delegate_run.dispatch", new=AsyncMock()),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch("app.tools.delegate_run._discard_browser_scope", new=AsyncMock()),
            patch("app.tools.delegate._resolve_subagent_vision", new=AsyncMock(return_value=False)),
        ]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)
        tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
        config = {"metadata": {"tool_call_id": worker_id, "surface": "local", "model_config": MODEL_CONFIG}}
        args = {"name": "general-purpose", "task": "调研", "wait": False, **extra}
        return json.loads(await tool.ainvoke(args, config=config))

    def _free_one_slot(self) -> None:
        bg.finish(THREAD, "busy-0", bg.STATUS_DONE, "完成")
        admission.slot_freed(THREAD)

    async def test_queued_background_run_starts_when_a_slot_frees(self) -> None:
        consume = AsyncMock(return_value={"messages": [AIMessage(content="排到后的结论")], "iteration": 1})
        result = await self._dispatch(consume)
        self.assertEqual(result["status"], "queued")
        self.assertEqual((result["position"], result["waiting_for"]), (1, SUBAGENT_WAITING_FOR_BACKGROUND))
        await asyncio.sleep(SHORT_WAIT)
        consume.assert_not_awaited()
        self.assertEqual(bg.running_count(THREAD), SUBAGENT_MAX_BACKGROUND)

        self._free_one_slot()
        job = bg._threads[THREAD].jobs["late"]
        await job.task
        consume.assert_awaited_once()
        self.assertEqual((job.status, job.answer), (bg.STATUS_DONE, "排到后的结论"))

    async def test_queued_dispatch_keeps_the_tier_note(self) -> None:
        result = await self._dispatch(AsyncMock(), name="writer", tier="fast")
        self.assertEqual(result["status"], "queued")
        self.assertIn(FAST_WRITER_NOTE, result["note"])
        job = bg._threads[THREAD].jobs["late"]
        job.task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await job.task

    async def test_user_can_cancel_a_queued_background_run(self) -> None:
        consume = AsyncMock()
        await self._dispatch(consume)
        await _until(lambda: "late" in admission._queues.get((THREAD, admission.KIND_BACKGROUND), MagicMock()).keys)
        await asyncio.sleep(SHORT_WAIT)
        self.assertEqual(cancel_subagent(THREAD, "late"), "cancelled")
        job = bg._threads[THREAD].jobs["late"]
        await job.task
        self.assertEqual(job.status, bg.STATUS_CANCELLED)
        self._free_one_slot()
        await asyncio.sleep(SHORT_WAIT)
        consume.assert_not_awaited()

    async def test_turn_interrupt_withdraws_the_queued_background_run(self) -> None:
        consume = AsyncMock()
        await self._dispatch(consume)
        job = bg._threads[THREAD].jobs["late"]
        self.cancel_event.set()
        await job.task
        # 登记撤掉：结论不送达，名额让出后也不会自己跑起来。
        self.assertNotIn("late", bg._threads[THREAD].jobs)
        self._free_one_slot()
        await asyncio.sleep(SHORT_WAIT)
        consume.assert_not_awaited()
        self.assertEqual(admission.queue_length(THREAD, admission.KIND_BACKGROUND), 0)

    async def test_timeout_reports_the_original_background_limit(self) -> None:
        consume = AsyncMock()
        with patch.object(delegate_queue, "SUBAGENT_BACKGROUND_QUEUE_MAX_WAIT_SECONDS", SHORT_WAIT):
            await self._dispatch(consume)
            job = bg._threads[THREAD].jobs["late"]
            await job.task
        self.assertEqual(job.status, bg.STATUS_ERROR)
        self.assertEqual(json.loads(job.answer)["error"]["code"], "background_limit")
        consume.assert_not_awaited()


def _status_error(status: int, body: str) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", "http://127.0.0.1/secure/subagent-state")
    response = httpx.Response(status, request=request, text=body)
    return httpx.HTTPStatusError(f"{status} for url: {body}", request=request, response=response)


class LeaseRetryTests(unittest.IsolatedAsyncioTestCase):
    async def _call(self, side_effect) -> tuple[Any, AsyncMock]:
        call = AsyncMock(side_effect=side_effect)
        with patch.object(delegate_lease, "SUBAGENT_LEASE_RETRY_BACKOFF_SECONDS", 0):
            try:
                return await delegate_lease.acquire_with_retry(call), call
            except Exception as error:
                return error, call

    async def test_retries_server_errors_and_busy_lease_until_success(self) -> None:
        busy = _status_error(409, SUBAGENT_LEASE_BUSY_TEXT)
        result, call = await self._call([_status_error(503, "示例故障"), busy, busy, {"revision": 1}])
        self.assertEqual(result, {"revision": 1})
        self.assertEqual(call.await_count, 4)

    async def test_gives_up_after_three_retries_with_the_last_error(self) -> None:
        errors = [_status_error(500, f"示例故障 {index}") for index in range(SUBAGENT_LEASE_RETRIES + 2)]
        result, call = await self._call(errors)
        # 1 次原始调用 + 3 次重试。
        self.assertIs(result, errors[SUBAGENT_LEASE_RETRIES])
        self.assertEqual(call.await_count, 4)

    async def test_other_client_errors_are_not_retried(self) -> None:
        for error in (_status_error(409, "示例冲突"), _status_error(400, "示例参数错误"), RuntimeError("示例")):
            result, call = await self._call([error, {"revision": 1}])
            self.assertIs(result, error)
            self.assertEqual(call.await_count, 1)
