"""后台子代理：派出即返回、事件改道、结论只送达一次、主图送达点。"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.nodes.background_inbox import make_background_inbox_node
from app.agent.subagents import SubAgentRegistry, SubAgentSpec
from app.api.agent import cancel_state
from app.primitives.messages import AIMessage, HumanMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_admission as admission
from app.tools import delegate_background as bg
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_constants import (
    SUBAGENT_BACKGROUND_CLAIM_LEASE_SECONDS,
    SUBAGENT_BACKGROUND_QUEUE_MAX_LENGTH,
    SUBAGENT_MAX_BACKGROUND,
)

THREAD = "thread-bg"
STREAM = "stream-bg"
MODEL_CONFIG = {"agent": "openai/main", "subagent": "anthropic/sub"}


def _config(worker_id: str) -> dict:
    return {"metadata": {"tool_call_id": worker_id, "surface": "local", "model_config": MODEL_CONFIG}}


def _job(worker_id: str) -> bg.BackgroundJob:
    return bg.BackgroundJob(THREAD, worker_id, "researcher", "调研", STREAM)


class BackgroundRegistryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()

    def tearDown(self) -> None:
        bg.reset_for_tests()

    async def test_finished_result_is_taken_only_once(self) -> None:
        bg.register(_job("w1"))
        self.assertEqual(bg.running_count(THREAD), 1)
        bg.finish(THREAD, "w1", bg.STATUS_DONE, "结论")
        self.assertTrue(bg.has_undelivered(THREAD))
        taken = bg.take_finished(THREAD)
        self.assertEqual([item["answer"] for item in taken], ["结论"])
        self.assertEqual(bg.take_finished(THREAD), [])
        self.assertFalse(bg.has_undelivered(THREAD))

    async def test_poll_returns_events_after_cursor(self) -> None:
        bg.register(_job("w1"))
        bg.record_event(THREAD, "worker_token", {"worker_id": "w1", "content": "a"})
        bg.record_event(THREAD, "worker_token", {"worker_id": "w1", "content": "b"})
        first = await bg.poll(THREAD, 0, 0)
        self.assertEqual([event["content"] for event in first["events"]], ["a", "b"])
        second = await bg.poll(THREAD, first["cursor"], 0)
        self.assertEqual(second["events"], [])
        self.assertEqual([job["worker_id"] for job in second["running"]], ["w1"])

    async def test_long_poll_wakes_on_finish(self) -> None:
        bg.register(_job("w1"))
        waiter = asyncio.create_task(bg.poll(THREAD, 0, 5_000))
        await asyncio.sleep(0.01)
        self.assertFalse(waiter.done())
        bg.finish(THREAD, "w1", bg.STATUS_DONE, "好了")
        snapshot = await asyncio.wait_for(waiter, 1)
        self.assertEqual(snapshot["undelivered"], 1)
        self.assertEqual(snapshot["running"], [])

    async def test_long_poll_wakes_on_new_registration(self) -> None:
        bg.register(_job("w1"))
        waiter = asyncio.create_task(bg.poll(THREAD, 0, 5_000))
        await asyncio.sleep(0.01)
        self.assertFalse(waiter.done())
        bg.register(bg.BackgroundJob(THREAD, "t1", "terminal", "等待构建", STREAM, kind=bg.KIND_TERMINAL))
        snapshot = await asyncio.wait_for(waiter, 1)
        self.assertEqual(
            [(job["worker_id"], job["kind"]) for job in snapshot["running"]],
            [("w1", bg.KIND_SUBAGENT), ("t1", bg.KIND_TERMINAL)],
        )

    async def test_unknown_thread_poll_is_empty(self) -> None:
        snapshot = await bg.poll("nobody", 3, 10)
        self.assertEqual(snapshot, {"events": [], "cursor": 3, "running": [], "undelivered": 0, "compactions": 0})


class BackgroundClaimLeaseTests(unittest.TestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()
        bg.register(_job("w1"))
        bg.finish(THREAD, "w1", bg.STATUS_DONE, "结论")

    def tearDown(self) -> None:
        bg.reset_for_tests()

    def test_claim_is_leased_until_settled_delivered(self) -> None:
        claim_id, results = bg.claim_finished(THREAD)
        self.assertTrue(claim_id)
        self.assertEqual([item["answer"] for item in results], ["结论"])
        # 租约内：再认领、轮内送达、待送达计数都看不到它。
        self.assertEqual(bg.claim_finished(THREAD), ("", []))
        self.assertEqual(bg.take_finished(THREAD), [])
        self.assertFalse(bg.has_undelivered(THREAD))
        self.assertEqual(bg.settle_claim(THREAD, claim_id, True), 1)
        self.assertEqual(bg.claim_finished(THREAD), ("", []))
        self.assertEqual(bg.take_finished(THREAD), [])

    def test_released_claim_returns_to_pending(self) -> None:
        claim_id, _ = bg.claim_finished(THREAD)
        self.assertEqual(bg.settle_claim(THREAD, claim_id, False), 1)
        self.assertTrue(bg.has_undelivered(THREAD))
        again, results = bg.claim_finished(THREAD)
        self.assertNotEqual(again, claim_id)
        self.assertEqual(len(results), 1)

    def test_expired_lease_is_claimable_and_late_settle_is_ignored(self) -> None:
        claim_id, _ = bg.claim_finished(THREAD)
        bg._threads[THREAD].jobs["w1"].claimed_at -= SUBAGENT_BACKGROUND_CLAIM_LEASE_SECONDS
        self.assertTrue(bg.has_undelivered(THREAD))
        fresh, results = bg.claim_finished(THREAD)
        self.assertEqual(len(results), 1)
        self.assertEqual(bg.settle_claim(THREAD, claim_id, True), 0)
        self.assertEqual(bg.settle_claim(THREAD, fresh, True), 1)

    def test_expired_lease_can_be_taken_in_turn(self) -> None:
        claim_id, _ = bg.claim_finished(THREAD)
        bg._threads[THREAD].jobs["w1"].claimed_at -= SUBAGENT_BACKGROUND_CLAIM_LEASE_SECONDS
        self.assertEqual(len(bg.take_finished(THREAD)), 1)
        self.assertEqual(bg.settle_claim(THREAD, claim_id, False), 0)
        self.assertFalse(bg.has_undelivered(THREAD))

    def test_settle_unknown_claim_is_noop(self) -> None:
        self.assertEqual(bg.settle_claim(THREAD, "", True), 0)
        self.assertEqual(bg.settle_claim(THREAD, "missing", True), 0)
        self.assertEqual(bg.settle_claim("nobody", "missing", True), 0)
        self.assertTrue(bg.has_undelivered(THREAD))


class BackgroundDelegateTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()
        admission.reset_for_tests()
        self.registry = SubAgentRegistry()
        self.registry.register(SubAgentSpec(name="general-purpose", description="通用子代理示例"))
        self.cancel_event = asyncio.Event()
        cancel_state._stream_cancel_events[STREAM] = self.cancel_event
        self.tokens = (current_thread_id.set(THREAD), current_stream_id.set(STREAM))

    def tearDown(self) -> None:
        current_stream_id.reset(self.tokens[1])
        current_thread_id.reset(self.tokens[0])
        cancel_state._stream_cancel_events.pop(STREAM, None)
        bg.reset_for_tests()
        admission.reset_for_tests()

    async def _invoke(self, consume, dispatch, *, wait: bool = False, worker_id: str = "worker-1") -> str:
        with (
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate_run.consume_subagent_events", new=consume),
            patch("app.tools.delegate_run.dispatch", new=dispatch),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch("app.tools.delegate_run._discard_browser_scope", new=AsyncMock()),
            patch("app.tools.delegate._resolve_subagent_vision", new=AsyncMock(return_value=False)),
        ):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            result = await tool.ainvoke(
                {"name": "general-purpose", "task": "调研模型链路", "wait": wait},
                config=_config(worker_id),
            )
            job = bg._threads.get(THREAD, bg._ThreadJobs()).jobs.get(worker_id)
            if job is not None and job.task is not None:
                await job.task
        return result

    async def test_background_run_returns_immediately_and_delivers_later(self) -> None:
        release = asyncio.Event()

        async def consume(*_args, **kwargs):
            self.assertIn("on_custom", kwargs)
            await release.wait()
            return {"messages": [AIMessage(content="后台结论")], "iteration": 1}

        dispatch = AsyncMock()
        with (
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate_run.consume_subagent_events", new=consume),
            patch("app.tools.delegate_run.dispatch", new=dispatch),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch("app.tools.delegate_run._discard_browser_scope", new=AsyncMock()),
            patch("app.tools.delegate._resolve_subagent_vision", new=AsyncMock(return_value=False)),
        ):
            tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
            result = json.loads(
                await tool.ainvoke(
                    {"name": "general-purpose", "task": "调研模型链路"},
                    config=_config("worker-1"),
                )
            )
            self.assertEqual(result["status"], bg.STATUS_RUNNING)
            self.assertEqual(bg.running_count(THREAD), 1)
            # 派它的那一轮结束：之后的事件只进缓冲。
            cancel_state._stream_cancel_events.pop(STREAM, None)
            release.set()
            await bg._threads[THREAD].jobs["worker-1"].task

        dispatched = [call.args[0] for call in dispatch.await_args_list]
        self.assertEqual(dispatched, ["worker_spawned"])
        buffered = (await bg.poll(THREAD, 0, 0))["events"]
        self.assertEqual([event["type"] for event in buffered], ["worker_done"])
        taken = bg.take_finished(THREAD)
        self.assertEqual(taken[0]["answer"], "后台结论")
        self.assertEqual(taken[0]["status"], bg.STATUS_DONE)

    async def test_wait_true_keeps_blocking_behavior(self) -> None:
        consume = AsyncMock(return_value={"messages": [AIMessage(content="同步结论")], "iteration": 1})
        result = await self._invoke(consume, AsyncMock(), wait=True)
        self.assertEqual(result, "同步结论")
        self.assertNotIn("on_custom", consume.await_args.kwargs)
        self.assertEqual(bg.running_count(THREAD), 0)

    async def test_background_limit_rejects_extra_runs_when_queue_is_full(self) -> None:
        # 名额满时先排队（#26，见 test_delegate_queue）；队列也满了才报原来的 background_limit。
        for index in range(SUBAGENT_MAX_BACKGROUND):
            bg.register(_job(f"busy-{index}"))
        for index in range(SUBAGENT_BACKGROUND_QUEUE_MAX_LENGTH):
            admission.enqueue(THREAD, admission.KIND_BACKGROUND, f"queued-{index}")
        consume = AsyncMock()
        result = json.loads(await self._invoke(consume, AsyncMock(), worker_id="extra"))
        self.assertEqual(result["error"]["code"], "background_limit")
        consume.assert_not_awaited()

    async def test_subtree_approval_is_buffered_after_stream_ends(self) -> None:
        async def consume(*_args, on_custom, **_kwargs):
            cancel_state._stream_cancel_events.pop(STREAM, None)
            await on_custom("tool_permission_request", {"approval_id": "a1", "tool_name": "shell"})
            await on_custom("some_private_event", {"x": 1})
            return {"messages": [AIMessage(content="ok")], "iteration": 1}

        await self._invoke(consume, AsyncMock())
        events = (await bg.poll(THREAD, 0, 0))["events"]
        approvals = [event for event in events if event["type"] == "tool_permission_request"]
        self.assertEqual(len(approvals), 1)
        self.assertEqual(approvals[0]["worker_id"], "worker-1")
        self.assertEqual(approvals[0]["approval_id"], "a1")
        self.assertNotIn("some_private_event", [event["type"] for event in events])


class BackgroundInboxTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()
        self.token = current_thread_id.set(THREAD)

    def tearDown(self) -> None:
        current_thread_id.reset(self.token)
        bg.reset_for_tests()

    async def test_inbox_is_noop_without_results(self) -> None:
        node = make_background_inbox_node()
        self.assertEqual(await node({"messages": []}), {})

    async def test_inbox_injects_finished_results_once(self) -> None:
        bg.register(_job("w1"))
        bg.finish(THREAD, "w1", bg.STATUS_DONE, "定价是 9 元")
        node = make_background_inbox_node()
        update = await node({"messages": []})
        message = update["messages"][0]
        self.assertIsInstance(message, HumanMessage)
        self.assertIn("定价是 9 元", message.content)
        self.assertIn("[Background subagent results]", message.content)
        self.assertEqual(await node({"messages": []}), {})


if __name__ == "__main__":
    unittest.main()
