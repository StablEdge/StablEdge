"""终端后台等待：必须有中止条件、先探测再后台、到点送达、用户终止会关终端。"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.nodes.background_inbox import TASK_HEADER, format_background_results
from app.agent.services.unattended_policy import META_UNATTENDED
from app.runtime.context import current_thread_id, current_tool_call_id
from app.tools import delegate_background as bg
from app.tools import shell_tool
from app.tools.delegate_cancel import cancel_subagent

THREAD = "thread-term"
SHELL = "sh-1"

PENDING = {"status": "running", "cursor": 5, "command_done_supported": True}
DONE = {
    "status": "running",
    "cursor": 42,
    "command_done": True,
    "command_exit_code": 0,
    "command_done_supported": True,
    "output_delta": "building...\nBuild succeeded",
}


def _proxy(*results: object) -> MagicMock:
    proxy = MagicMock()
    proxy.terminal_wait = AsyncMock(side_effect=list(results))
    proxy.terminal_kill = AsyncMock(return_value={})
    return proxy


def _proxy_then_block(*results: dict) -> MagicMock:
    """前几次 wait 依次返回 ``results``，之后一直挂着（模拟命令还在跑）。"""
    proxy = _proxy()
    queued = list(results)

    async def _wait(*_args: object, **_kwargs: object) -> dict:
        if queued:
            return queued.pop(0)
        await asyncio.Event().wait()
        return {}

    proxy.terminal_wait.side_effect = _wait
    return proxy


class TerminalBackgroundTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()
        shell_tool._SHELL_WAIT_CURSORS.clear()
        self.thread_token = current_thread_id.set(THREAD)
        self.call_token = current_tool_call_id.set("call-1")

    def tearDown(self) -> None:
        current_tool_call_id.reset(self.call_token)
        current_thread_id.reset(self.thread_token)
        bg.reset_for_tests()

    async def _start(self, proxy: MagicMock, *, until: str = "command_done", pattern: str = "", meta=None) -> str:
        with patch.object(shell_tool, "_proxy", return_value=proxy):
            return await shell_tool._shell_wait_background(SHELL, None, pattern, -1, until, "等待构建", meta or {})

    async def _settle(self) -> None:
        job = bg._threads[THREAD].jobs["call-1"]
        assert job.task is not None
        await asyncio.wait([job.task])

    async def test_requires_stop_condition(self) -> None:
        proxy = _proxy()
        out = json.loads(await self._start(proxy, until="output"))
        self.assertEqual(out["error"]["code"], "stop_condition_required")
        proxy.terminal_wait.assert_not_called()

    async def test_already_finished_returns_synchronously(self) -> None:
        out = await self._start(_proxy(DONE))
        self.assertIn("[command finished, exit_code: 0]", out)
        self.assertEqual(bg.running_count(THREAD, bg.KIND_TERMINAL), 0)
        self.assertEqual(shell_tool._SHELL_WAIT_CURSORS[SHELL], 42)

    async def test_shell_without_markers_needs_pattern(self) -> None:
        out = json.loads(await self._start(_proxy({**PENDING, "command_done_supported": False})))
        self.assertEqual(out["error"]["code"], "stop_condition_required")
        self.assertEqual(bg.running_count(THREAD, bg.KIND_TERMINAL), 0)

    async def test_unattended_without_wake_host_is_refused(self) -> None:
        out = json.loads(await self._start(_proxy(), meta={META_UNATTENDED: True}))
        self.assertEqual(out["error"]["code"], "background_unavailable")

    async def test_runs_in_background_and_delivers_result(self) -> None:
        proxy = _proxy(PENDING, DONE)
        out = json.loads(await self._start(proxy))
        self.assertTrue(out["background"])
        self.assertEqual(out["worker_id"], "call-1")
        running = bg.snapshot(THREAD, 0)["running"]
        self.assertEqual(
            [(job["kind"], job["shell_id"], job["title"]) for job in running], [("terminal", SHELL, "等待构建")]
        )
        self.assertEqual(bg.running_count(THREAD), 0, "terminal jobs do not count against the subagent limit")

        await self._settle()
        self.assertEqual(proxy.terminal_wait.await_args.args[1], 3600)
        taken = bg.take_finished(THREAD)
        self.assertEqual(taken[0]["status"], bg.STATUS_DONE)
        self.assertIn("退出码 0", taken[0]["answer"])
        self.assertIn("Build succeeded", taken[0]["answer"])
        self.assertTrue(format_background_results(taken).startswith(TASK_HEADER))
        self.assertEqual(shell_tool._SHELL_WAIT_CURSORS[SHELL], 42)

    async def test_failed_command_and_timeout_statuses(self) -> None:
        await self._start(_proxy(PENDING, {**DONE, "command_exit_code": 1}))
        await self._settle()
        self.assertEqual(bg.take_finished(THREAD)[0]["status"], bg.STATUS_ERROR)

        bg.reset_for_tests()
        await self._start(_proxy(PENDING, {**DONE, "command_exit_code": None}))
        await self._settle()
        unknown = bg.take_finished(THREAD)[0]
        self.assertIn("读不到退出码", unknown["answer"])
        self.assertNotIn("退出码 None", unknown["answer"])

        bg.reset_for_tests()
        await self._start(_proxy(PENDING, {**PENDING, "output_delta": "still compiling"}))
        await self._settle()
        result = bg.take_finished(THREAD)[0]
        self.assertEqual(result["status"], bg.STATUS_TIMEOUT)
        self.assertIn("命令还在运行", result["answer"])

    async def test_duplicate_watch_on_same_shell_is_refused(self) -> None:
        proxy = _proxy_then_block(PENDING)
        await self._start(proxy)
        current_tool_call_id.set("call-2")
        out = json.loads(await self._start(proxy))
        self.assertEqual(out["error"]["code"], "already_watching")
        bg._threads[THREAD].jobs["call-1"].task.cancel()

    async def test_user_cancel_kills_terminal_and_notifies(self) -> None:
        proxy = _proxy_then_block(PENDING)
        await self._start(proxy)
        await asyncio.sleep(0)
        self.assertEqual(cancel_subagent(THREAD, "call-1"), "cancelled")
        await self._settle()
        proxy.terminal_kill.assert_awaited_once()
        result = bg.take_finished(THREAD)[0]
        self.assertEqual(result["status"], bg.STATUS_CANCELLED)
        self.assertIn("用户终止了", result["answer"])
        self.assertTrue(result["answer"].endswith("[shell_end reason=cancelled code=none code_source=unavailable]"))

    async def test_app_exit_interrupts_the_wait(self) -> None:
        await self._start(_proxy_then_block(PENDING))
        await asyncio.sleep(0)
        bg._threads[THREAD].jobs["call-1"].task.cancel()
        await self._settle()
        result = bg.take_finished(THREAD)[0]
        self.assertEqual(result["status"], bg.STATUS_CANCELLED)
        self.assertTrue(result["answer"].endswith("[shell_end reason=interrupted code=none code_source=unavailable]"))

    async def test_delivered_text_carries_host_outcome(self) -> None:
        outcome = {"reason": "still_running", "code": None, "code_source": "unavailable", "wait_secs": 3600}
        await self._start(_proxy(PENDING, {**PENDING, "outcome": outcome}))
        await self._settle()
        answer = bg.take_finished(THREAD)[0]["answer"]
        self.assertTrue(
            answer.endswith("[shell_end reason=still_running code=none code_source=unavailable wait_secs=3600]")
        )

    async def test_only_the_background_wait_asks_to_wake_on_failure(self) -> None:
        proxy = _proxy(PENDING, DONE)
        await self._start(proxy)
        await self._settle()
        probe, background = proxy.terminal_wait.await_args_list
        self.assertFalse(probe.kwargs["wake_on_failure"])
        self.assertTrue(background.kwargs["wake_on_failure"])

    async def test_failure_line_wakes_with_error_status(self) -> None:
        outcome = {
            "reason": "still_running",
            "code": None,
            "code_source": "unavailable",
            "wait_secs": 3600,
            "suspected_failure": True,
        }
        woken = {**PENDING, "cursor": 77, "failure_line": "npm ERR! code ELIFECYCLE", "outcome": outcome}
        await self._start(_proxy(PENDING, woken), pattern="ready")
        await self._settle()
        result = bg.take_finished(THREAD)[0]
        self.assertEqual(result["status"], bg.STATUS_ERROR)
        self.assertIn("输出出现失败迹象：npm ERR! code ELIFECYCLE", result["answer"])
        self.assertIn("进程未结束", result["answer"])
        self.assertTrue(
            result["answer"].endswith(
                "[shell_end reason=still_running code=none code_source=unavailable wait_secs=3600 suspected_failure=1]"
            )
        )
        self.assertEqual(shell_tool._SHELL_WAIT_CURSORS[SHELL], 77)

    async def test_completion_wins_over_failure_line(self) -> None:
        await self._start(_proxy(PENDING, {**DONE, "failure_line": "error: x"}))
        await self._settle()
        result = bg.take_finished(THREAD)[0]
        self.assertEqual(result["status"], bg.STATUS_DONE)
        self.assertNotIn("失败迹象", result["answer"])

    async def test_wait_error_still_ends_with_shell_end(self) -> None:
        proxy = _proxy(PENDING, RuntimeError("host unreachable"))
        await self._start(proxy)
        await self._settle()
        result = bg.take_finished(THREAD)[0]
        self.assertEqual(result["status"], bg.STATUS_ERROR)
        self.assertIn("后台等待出错：host unreachable", result["answer"])
        self.assertTrue(result["answer"].endswith("[shell_end reason=interrupted code=none code_source=unavailable]"))

    async def test_tool_dispatches_background_wait(self) -> None:
        with patch.object(shell_tool, "_proxy", return_value=_proxy(DONE)):
            out = await shell_tool.terminal._arun(
                action="wait",
                shell_id=SHELL,
                timeout=None,
                pattern="",
                from_cursor=-1,
                until="command_done",
                background=True,
                action_name="",
                config={"metadata": {}},
            )
        self.assertIn("[command finished", out)


if __name__ == "__main__":
    unittest.main()
