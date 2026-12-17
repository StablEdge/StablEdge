"""wait=true 的同步子代理在 ``_run_graph`` 等待子图时被外层取消（整轮停止）。

对照：用户只中止这个子任务（``cancel_subagent``）时父轮拿到「已中止」结果、不被取消。
"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.subagents import SubAgentRegistry, SubAgentSpec
from app.runtime.context import current_thread_id
from app.tools import delegate_cancel
from app.tools.delegate import create_subagent_tool
from app.tools.delegate_cancel import SUBAGENT_CANCELLED_MESSAGE, cancel_subagent

THREAD = "thread-sync-cancel"


def _config(worker_id: str) -> dict:
    return {"metadata": {"tool_call_id": worker_id, "surface": "local", "model_config": {"agent": "openai/main"}}}


class SyncSubagentCancelTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.registry = SubAgentRegistry()
        self.registry.register(SubAgentSpec(name="general-purpose", description="通用子代理示例"))
        self.token = current_thread_id.set(THREAD)
        self.started = asyncio.Event()
        self.child_cancelled = False
        self.dispatch = AsyncMock()

    def tearDown(self) -> None:
        current_thread_id.reset(self.token)

    async def _consume(self, *_args, **_kwargs):
        self.started.set()
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            self.child_cancelled = True
            raise
        return {"messages": []}

    def _patches(self):
        return (
            patch("app.agent.graph.build_agent_graph", return_value=MagicMock()),
            patch("app.tools.delegate_run.consume_subagent_events", new=self._consume),
            patch("app.tools.delegate_run.dispatch", new=self.dispatch),
            patch("app.tools.delegate_run.record_subagent_run"),
            patch("app.tools.delegate_run._discard_browser_scope", new=AsyncMock()),
            patch("app.tools.delegate._resolve_subagent_vision", new=AsyncMock(return_value=False)),
        )

    def _worker_done(self, worker_id: str) -> list[dict]:
        return [
            call.args[1]
            for call in self.dispatch.await_args_list
            if call.args[0] == "worker_done" and call.args[1].get("worker_id") == worker_id
        ]

    async def _start(self, worker_id: str) -> asyncio.Task:
        tool = create_subagent_tool(MagicMock(), self.registry, [], MagicMock())
        parent = asyncio.create_task(
            tool.ainvoke({"name": "general-purpose", "task": "调研", "wait": True}, config=_config(worker_id))
        )
        await asyncio.wait_for(self.started.wait(), timeout=5)
        self.assertIn(worker_id, delegate_cancel.running_workers(THREAD))
        return parent

    async def test_outer_cancel_cancels_child_emits_cancelled_done_and_propagates(self) -> None:
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5]:
            parent = await self._start("w-outer")
            parent.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(parent, timeout=5)

        self.assertTrue(self.child_cancelled, "子图 task 应随外层取消一起被取消")
        done = self._worker_done("w-outer")
        self.assertEqual(len(done), 1, "外层取消也必须给卡片发一次 worker_done 收尾")
        self.assertIs(done[0]["cancelled"], True)
        self.assertIs(done[0]["success"], False)
        self.assertEqual(delegate_cancel.running_workers(THREAD), [])
        self.assertNotIn((THREAD, "w-outer"), delegate_cancel._running)
        self.assertNotIn((THREAD, "w-outer"), delegate_cancel._user_cancelled)
        self.assertEqual(cancel_subagent(THREAD, "w-outer"), "not_running")

    async def test_user_cancel_only_stops_subagent_and_parent_gets_cancelled_result(self) -> None:
        p = self._patches()
        with p[0], p[1], p[2], p[3], p[4], p[5]:
            parent = await self._start("w-user")
            self.assertEqual(cancel_subagent(THREAD, "w-user"), "cancelled")
            result = await asyncio.wait_for(parent, timeout=5)

        self.assertFalse(parent.cancelled())
        self.assertTrue(self.child_cancelled)
        payload = json.loads(result)
        self.assertIs(payload["cancelled"], True)
        self.assertEqual(payload["message"], SUBAGENT_CANCELLED_MESSAGE)
        done = self._worker_done("w-user")
        self.assertEqual(len(done), 1)
        self.assertIs(done[0]["cancelled"], True)
        self.assertEqual(delegate_cancel.running_workers(THREAD), [])
        self.assertNotIn((THREAD, "w-user"), delegate_cancel._user_cancelled)


if __name__ == "__main__":
    unittest.main()
