"""真实后台调用点脱开派发那一轮的事件总线：业务 contextvar 与 RunContext 照旧，行为不回归。

后台任务里没有事件出口、run 栈为空（发的事件不进已关闭的主流，也不挂在主图下）；派发方自己的
context 不受影响（对齐稿 F1、I7）。
"""

from __future__ import annotations

import asyncio
import unittest
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.eventbus.bus import CallbackTarget
from app.agent.eventbus.constants import SCOPE_TOOL
from app.agent.eventbus.events import BusEvent
from app.agent.eventbus.run_context import RunContext, current_run_context, use_run_context
from app.agent.eventbus.scope import current_position, has_target, run_scope, use_bus
from app.runtime.context import current_thread_id, current_tool_call_id
from app.tools import delegate_admission as admission
from app.tools import delegate_background as bg
from app.tools import delegate_background_launch as launch_mod
from app.tools import shell_tool

THREAD = "thread-detached"
SHELL = "sh-detached"
STREAM = "stream-detached"
TURN_META = {"chat_mode": "agent", "thread_id": THREAD}
TURN_TOOL = "terminal"

PENDING = {"status": "running", "cursor": 5, "command_done_supported": True}
DONE = {
    "status": "running",
    "cursor": 9,
    "command_done": True,
    "command_exit_code": 0,
    "command_done_supported": True,
    "output_delta": "ok",
}


@dataclass(frozen=True)
class _Snapshot:
    """某个时刻看到的总线状态。"""

    on_bus: bool
    depth: int
    request: dict[str, Any]
    thread: str | None


def _snapshot() -> _Snapshot:
    return _Snapshot(
        on_bus=has_target(),
        depth=len(current_position().scopes),
        request=dict(current_run_context().request),
        thread=current_thread_id.get(),
    )


class BackgroundDetachedTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()
        admission.reset_for_tests()
        shell_tool._SHELL_WAIT_CURSORS.clear()
        self.events: list[BusEvent] = []
        self.turn = ExitStack()
        self.turn.callback(current_thread_id.reset, current_thread_id.set(THREAD))
        self.turn.callback(current_tool_call_id.reset, current_tool_call_id.set("call-1"))
        # 代表那一轮：总线出口、工具 scope、请求级 metadata。
        self.turn.enter_context(use_bus(CallbackTarget(self.events.append)))
        self.turn.enter_context(use_run_context(RunContext(thread_id=THREAD, request=dict(TURN_META))))
        self.turn.enter_context(run_scope(SCOPE_TOOL, TURN_TOOL))

    def tearDown(self) -> None:
        self.turn.close()
        admission.reset_for_tests()
        bg.reset_for_tests()

    def _assert_detached(self, seen: _Snapshot) -> None:
        self.assertFalse(seen.on_bus, "background tasks have no event target")
        self.assertEqual(seen.depth, 0, "background tasks start from an empty run stack")
        self.assertEqual(seen.request, TURN_META)
        self.assertEqual(seen.thread, THREAD)

    def _assert_caller_untouched(self) -> None:
        self.assertTrue(has_target(), "the caller context keeps its event target")
        self.assertGreater(len(current_position().scopes), 0)

    async def test_terminal_background_wait_runs_detached(self) -> None:
        seen: list[_Snapshot] = []
        replies = [PENDING, DONE]

        async def _wait(*_args: object, **_kwargs: object) -> dict:
            seen.append(_snapshot())
            return replies.pop(0)

        proxy = MagicMock()
        proxy.terminal_wait = AsyncMock(side_effect=_wait)
        proxy.terminal_kill = AsyncMock(return_value={})
        with patch.object(shell_tool, "_proxy", return_value=proxy):
            await shell_tool._shell_wait_background(SHELL, None, "", -1, "command_done", "等待构建", {})
            job = bg._threads[THREAD].jobs["call-1"]
            assert job.task is not None
            await asyncio.wait([job.task])

        probe, background = seen
        self.assertTrue(probe.on_bus, "the in-turn probe keeps the turn event target")
        self.assertGreater(probe.depth, 0)
        self._assert_detached(background)
        self._assert_caller_untouched()
        self.assertEqual(bg.take_finished(THREAD)[0]["status"], bg.STATUS_DONE)

    async def test_delegate_launch_runs_detached(self) -> None:
        seen: list[_Snapshot] = []

        async def _run() -> tuple[str, str]:
            seen.append(_snapshot())
            return "结论", bg.STATUS_DONE

        job = bg.BackgroundJob(THREAD, "w1", "researcher", "调研", STREAM)
        launch_mod.launch(job, _run())
        assert job.task is not None
        await asyncio.wait([job.task])

        self._assert_detached(seen[0])
        self._assert_caller_untouched()
        finished = bg.take_finished(THREAD)[0]
        self.assertEqual((finished["status"], finished["answer"]), (bg.STATUS_DONE, "结论"))


if __name__ == "__main__":
    unittest.main()
