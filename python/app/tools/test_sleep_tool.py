"""sleep 工具：参数校验、到点送达、并发上限、✕ 取消、对话删除清理、期间用户消息标记。"""

from __future__ import annotations

import asyncio
import json
import unittest
from types import SimpleNamespace

from app.agent.nodes.background_inbox import format_background_results
from app.agent.prompts.shell_runtime_rules import get_shell_runtime_rules
from app.agent.services.thread_runtime_state import thread_runtime_snapshot
from app.agent.services.unattended_policy import META_UNATTENDED
from app.runtime.context import current_thread_id, current_tool_call_id
from app.tools import delegate_background as bg
from app.tools import sleep_background, sleep_tool
from app.tools.delegate_cancel import cancel_subagent
from app.tools.sleep_constants import (
    SLEEP_JOB_KIND,
    SLEEP_MAX_PER_THREAD,
    SLEEP_MAX_SECONDS,
    SLEEP_MIN_SECONDS,
)

THREAD = "thread-sleep"
#: 固定的挂起时刻（epoch 秒）；本地 HH:MM 随时区变，断言一律经 clock_label 换算。
T0 = 1_800_000_000.0


class _Gate:
    """可注入的 sleeper：记录请求的秒数，测试手动放行，不真等。"""

    def __init__(self) -> None:
        self.requested: list[float] = []
        self.release = asyncio.Event()

    async def __call__(self, seconds: float) -> None:
        self.requested.append(seconds)
        await self.release.wait()


def _code(out: str) -> str:
    return json.loads(out)["error"]["code"]


class ValidateTests(unittest.TestCase):
    def test_reason_required(self) -> None:
        self.assertEqual(_code(sleep_background.validate(60, "  ")), "reason_required")

    def test_bounds(self) -> None:
        self.assertEqual(_code(sleep_background.validate(SLEEP_MIN_SECONDS - 1, "x")), "sleep_too_short")
        too_long = json.loads(sleep_background.validate(SLEEP_MAX_SECONDS + 1, "x"))["error"]
        self.assertEqual(too_long["code"], "sleep_too_long")
        self.assertIn("超过 60 分钟请分段，到点后再挂一次", too_long["message"])
        self.assertEqual(sleep_background.validate(SLEEP_MIN_SECONDS, "x"), "")
        self.assertEqual(sleep_background.validate(SLEEP_MAX_SECONDS, "x"), "")


class PromptRuleTests(unittest.TestCase):
    def test_terminal_rules_require_sleep_for_promises(self) -> None:
        for remote in (False, True):
            rules = get_shell_runtime_rules(remote_workspace=remote)
            self.assertIn("you must call sleep; never just say it", rules)
            self.assertIn("never poll with sleep", rules)

    def test_tool_description_covers_restart_loss_and_events(self) -> None:
        description = sleep_tool.sleep.description
        self.assertIn("lost when the app restarts", description)
        self.assertIn("never poll with sleep", description)


class WakeTextTests(unittest.TestCase):
    def test_wake_text_has_time_duration_reason_and_plan(self) -> None:
        text = sleep_background.format_wake(T0, 1200, "看部署结果", False)
        self.assertIn(f"在 {sleep_background.clock_label(T0)} 挂的 sleep", text)
        self.assertIn("预定 20分钟", text)
        self.assertIn("原因：看部署结果", text)
        self.assertIn("现在继续做原计划的事", text)
        self.assertNotIn(sleep_background.USER_MESSAGED_MARK, text)

    def test_wake_text_marks_user_messages(self) -> None:
        text = sleep_background.format_wake(T0, 75, "r", True)
        self.assertIn("预定 1分15秒", text)
        self.assertIn("等待期间用户发过消息", text)


class SleepRunTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()
        sleep_background.reset_for_tests()
        self.thread_token = current_thread_id.set(THREAD)
        self.call_token = current_tool_call_id.set("call-sleep")

    def tearDown(self) -> None:
        current_tool_call_id.reset(self.call_token)
        current_thread_id.reset(self.thread_token)
        bg.reset_for_tests()
        sleep_background.reset_for_tests()

    async def _start(self, gate: _Gate, worker_id: str = "w1", seconds: int = 1200, reason: str = "看部署") -> str:
        return await sleep_background.start(
            seconds=seconds,
            reason=reason,
            worker_id=worker_id,
            parent_thread_id=THREAD,
            stream_id=THREAD,
            meta={},
            sleeper=gate,
            clock=lambda: T0,
        )

    async def test_wakes_on_time_and_delivers(self) -> None:
        gate = _Gate()
        receipt = json.loads(await self._start(gate))
        self.assertTrue(receipt["background"])
        self.assertEqual(receipt["wake_at_ms"], int((T0 + 1200) * 1000))
        self.assertEqual(receipt["wake_at"], sleep_background.clock_label(T0 + 1200))
        job = bg._threads[THREAD].jobs["w1"]
        self.assertEqual(
            (job.kind, job.name, job.title, job.shell_id),
            (SLEEP_JOB_KIND, "sleep", "看部署", str(receipt["wake_at_ms"])),
        )
        await asyncio.sleep(0)
        self.assertEqual(gate.requested, [1200])
        self.assertFalse(bg.has_undelivered(THREAD))

        gate.release.set()
        assert job.task is not None
        await asyncio.wait([job.task])
        self.assertEqual(job.status, bg.STATUS_DONE)
        results = bg.take_finished(THREAD)
        self.assertEqual(len(results), 1)
        content = format_background_results(results)
        self.assertIn("原因：看部署", content)
        self.assertIn("现在继续做原计划的事", content)
        self.assertNotIn("等待期间用户发过消息", content)

    async def test_user_message_during_sleep_is_marked_not_cancelled(self) -> None:
        gate = _Gate()
        await self._start(gate)
        sleep_background.note_message_request(SimpleNamespace(thread_id=THREAD, system_origin="subagent_results"))
        # 对话定时到点的无人值守轮不是用户发言。
        sleep_background.note_message_request(SimpleNamespace(thread_id=THREAD, system_origin="scheduled_task"))
        sleep_background.note_message_request(SimpleNamespace(thread_id=THREAD, system_origin=None, resume=True))
        self.assertFalse(sleep_background._sleepers[THREAD]["w1"].user_messaged)
        sleep_background.note_message_request(SimpleNamespace(thread_id=THREAD, system_origin=None))
        job = bg._threads[THREAD].jobs["w1"]
        self.assertEqual(job.status, bg.STATUS_RUNNING)
        gate.release.set()
        assert job.task is not None
        await asyncio.wait([job.task])
        self.assertIn("等待期间用户发过消息", job.answer)
        self.assertNotIn(THREAD, sleep_background._sleepers)

    async def test_fourth_sleep_rejected(self) -> None:
        gate = _Gate()
        for index in range(SLEEP_MAX_PER_THREAD):
            self.assertTrue(json.loads(await self._start(gate, worker_id=f"w{index}"))["ok"])
        self.assertEqual(_code(await self._start(gate, worker_id="w-extra")), "background_limit")
        self.assertEqual(bg.running_count(THREAD, SLEEP_JOB_KIND), SLEEP_MAX_PER_THREAD)
        snapshot = thread_runtime_snapshot(THREAD)
        self.assertEqual(snapshot.subagents, 0)
        gate.release.set()
        await asyncio.wait([job.task for job in bg.jobs_of(THREAD) if job.task is not None])

    async def test_user_cancel_never_delivers(self) -> None:
        gate = _Gate()
        await self._start(gate)
        job = bg._threads[THREAD].jobs["w1"]
        await asyncio.sleep(0)
        self.assertEqual(cancel_subagent(THREAD, "w1"), "cancelled")
        assert job.task is not None
        await asyncio.wait([job.task])
        gate.release.set()
        self.assertEqual(bg.take_finished(THREAD), [])
        self.assertEqual(bg.claim_finished(THREAD), ("", []))
        self.assertFalse(bg.has_undelivered(THREAD))
        self.assertNotIn(THREAD, bg._threads)
        self.assertNotIn(THREAD, sleep_background._sleepers)

    async def test_thread_delete_cleanup_cancels_through_same_channel(self) -> None:
        # 前端删除对话时对每个 kind=sleep 的登记发 agent_cancel_subagent（sleepThreadCleanup.ts），
        # sidecar 侧就是这条取消：登记撤回、计时 task 结束、什么都不留。
        gate = _Gate()
        await self._start(gate, worker_id="a")
        await self._start(gate, worker_id="b")
        await asyncio.sleep(0)
        tasks = [job.task for job in bg.jobs_of(THREAD) if job.task is not None]
        for job in bg.jobs_of(THREAD):
            self.assertEqual(cancel_subagent(THREAD, job.worker_id), "cancelled")
        await asyncio.wait(tasks)
        self.assertEqual(bg.jobs_of(THREAD), [])
        self.assertEqual(bg.snapshot(THREAD, 0)["running"], [])

    async def test_unattended_without_wake_loop_rejected(self) -> None:
        out = await sleep_background.start(
            seconds=60,
            reason="r",
            worker_id="w",
            parent_thread_id=THREAD,
            stream_id=THREAD,
            meta={META_UNATTENDED: True},
        )
        self.assertEqual(_code(out), "background_unavailable")

    async def test_tool_entry_validates_and_registers(self) -> None:
        empty = await sleep_tool.sleep.ainvoke({"seconds": 60, "reason": ""})
        self.assertEqual(_code(empty), "reason_required")
        short = await sleep_tool.sleep.ainvoke({"seconds": 5, "reason": "r"})
        self.assertEqual(_code(short), "sleep_too_short")
        ok = json.loads(await sleep_tool.sleep.ainvoke({"seconds": 60, "reason": "稍后复查"}))
        self.assertEqual(ok["worker_id"], "call-sleep")
        self.assertEqual(cancel_subagent(THREAD, "call-sleep"), "cancelled")
        job_task = [job.task for job in bg.jobs_of(THREAD) if job.task is not None]
        await asyncio.wait(job_task)


if __name__ == "__main__":
    unittest.main()
