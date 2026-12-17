"""cicd 工具：参数校验、宿主转发、审批 / 只读归类、后台等待送达与用户停止。"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

from app.agent.services.file_approval import requires_agent_safety_confirmation
from app.agent.services.tool_protocol import is_parallel_safe_tool_call, is_readonly_tool_call
from app.runtime.context import current_thread_id, current_tool_call_id
from app.tools import cicd_background, cicd_tool
from app.tools import delegate_background as bg
from app.tools.cicd_constants import CICD_READ_ACTIONS, CICD_TOOL_NAME, CICD_WRITE_ACTIONS
from app.tools.deferred_tool_constants import DEFERRED_TOOL_SUMMARIES
from app.tools.delegate_cancel import cancel_subagent

THREAD = "thread-ci"
RUNNING = {"run": {"id": "7", "name": "Build", "number": 3, "state": "running"}, "terminal": False, "jobs": []}
FAILED = {
    "run": {"id": "7", "name": "Build", "number": 3, "state": "failed", "webUrl": "https://ci/7"},
    "terminal": True,
    "jobs": [{"id": "11", "name": "test", "state": "failed"}, {"id": "12", "name": "lint", "state": "success"}],
}


class BuildParamsTests(unittest.TestCase):
    def test_rejects_unknown_action_and_missing_fields(self) -> None:
        self.assertIn("不支持", cicd_tool.build_params("delete_repo")[1])
        self.assertIn("ci_run_id, job_id", cicd_tool.build_params("logs")[1])
        self.assertIn("artifact_id", cicd_tool.build_params("download", run_id="1")[1])

    def test_run_normalizes_inputs_and_branch(self) -> None:
        params, error = cicd_tool.build_params(
            "run", workflow_id=" ci.yml ", branch="main", inputs={"dry": True, "n": 2}, acknowledged=True
        )
        self.assertEqual(error, "")
        self.assertEqual(
            params,
            {"workflow_id": "ci.yml", "branch": "main", "inputs": {"dry": "true", "n": "2"}, "acknowledged": True},
        )

    def test_branch_only_sent_where_meaningful(self) -> None:
        params, _ = cicd_tool.build_params("detail", run_id="5", branch="main")
        self.assertEqual(params, {"run_id": "5"})


class PolicyTests(unittest.TestCase):
    def test_write_actions_need_confirmation_read_actions_do_not(self) -> None:
        for action in CICD_WRITE_ACTIONS:
            self.assertTrue(requires_agent_safety_confirmation(CICD_TOOL_NAME, {"action": action}, True))
            self.assertFalse(requires_agent_safety_confirmation(CICD_TOOL_NAME, {"action": action}, False))
        for action in CICD_READ_ACTIONS | {"wait"}:
            self.assertFalse(requires_agent_safety_confirmation(CICD_TOOL_NAME, {"action": action}, True))

    def test_read_actions_are_readonly_and_parallel_safe(self) -> None:
        self.assertTrue(is_readonly_tool_call(CICD_TOOL_NAME, {"action": "logs"}))
        self.assertTrue(is_parallel_safe_tool_call(CICD_TOOL_NAME, {"action": "status"}))
        self.assertFalse(is_readonly_tool_call(CICD_TOOL_NAME, {"action": "run"}))
        self.assertFalse(is_parallel_safe_tool_call(CICD_TOOL_NAME, {"action": "cancel"}))

    def test_registered_as_deferred_tool(self) -> None:
        self.assertIn(CICD_TOOL_NAME, DEFERRED_TOOL_SUMMARIES)


class ToolCallTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        bg.reset_for_tests()
        self.thread_token = current_thread_id.set(THREAD)
        self.call_token = current_tool_call_id.set("call-ci")

    def tearDown(self) -> None:
        current_tool_call_id.reset(self.call_token)
        current_thread_id.reset(self.thread_token)
        bg.reset_for_tests()

    async def _invoke(self, proxy: MagicMock, args: dict) -> str:
        with patch.object(cicd_tool, "_proxy", return_value=proxy):
            return await cicd_tool.cicd.ainvoke(args)

    async def test_forwards_to_gateway_with_thread(self) -> None:
        proxy = MagicMock()
        proxy.cicd = AsyncMock(return_value={"runs": []})
        out = await self._invoke(proxy, {"action": "runs", "branch": "dev"})
        self.assertEqual(json.loads(out), {"runs": []})
        proxy.cicd.assert_awaited_once_with(thread_id=THREAD, action="runs", params={"branch": "dev"})

    async def test_gateway_error_is_returned_as_text(self) -> None:
        proxy = MagicMock()
        proxy.cicd = AsyncMock(side_effect=RuntimeError("CICD_READ_ONLY: 令牌只有只读权限"))
        out = await self._invoke(proxy, {"action": "cancel", "ci_run_id": "7", "action_name": "取消运行"})
        self.assertTrue(out.startswith("[error] CICD_READ_ONLY"))

    async def test_wait_returns_synchronously_when_already_finished(self) -> None:
        proxy = MagicMock()
        proxy.cicd = AsyncMock(return_value=FAILED)
        out = await self._invoke(proxy, {"action": "wait", "ci_run_id": "7"})
        self.assertIn("已结束：failed", out)
        self.assertIn("job_id=11", out)
        self.assertNotIn("job_id=12", out)
        self.assertEqual(bg.running_count(THREAD, bg.KIND_CI), 0)

    async def test_wait_runs_in_background_and_delivers(self) -> None:
        proxy = MagicMock()
        proxy.cicd = AsyncMock(side_effect=[RUNNING, RUNNING, FAILED])
        with patch.object(cicd_background, "CICD_WAIT_POLL_SECONDS", 0):
            out = json.loads(await self._invoke(proxy, {"action": "wait", "ci_run_id": "7", "action_name": "等待构建"}))
            self.assertTrue(out["background"])
            job = bg._threads[THREAD].jobs["call-ci"]
            self.assertEqual((job.kind, job.shell_id, job.title), (bg.KIND_CI, "7", "等待构建"))
            duplicate = json.loads(await self._invoke(proxy, {"action": "wait", "ci_run_id": "7"}))
            self.assertEqual(duplicate["error"]["code"], "already_watching")
            assert job.task is not None
            await asyncio.wait([job.task])
        self.assertEqual(job.status, bg.STATUS_ERROR)
        self.assertIn("失败任务 test", job.answer)

    async def test_user_stop_only_stops_waiting(self) -> None:
        proxy = MagicMock()
        proxy.cicd = AsyncMock(return_value=RUNNING)
        with patch.object(cicd_background, "CICD_WAIT_POLL_SECONDS", 3600):
            await self._invoke(proxy, {"action": "wait", "ci_run_id": "7"})
            job = bg._threads[THREAD].jobs["call-ci"]
            self.assertTrue(cancel_subagent(THREAD, "call-ci"))
            assert job.task is not None
            await asyncio.wait([job.task])
        self.assertEqual(job.status, bg.STATUS_CANCELLED)
        self.assertIn("没有取消", job.answer)


class FormatOutcomeTests(unittest.TestCase):
    def test_timeout_and_success(self) -> None:
        text, status = cicd_background.format_outcome("7", RUNNING, 75)
        self.assertEqual(status, bg.STATUS_TIMEOUT)
        self.assertIn("1分15秒", text)
        ok = {**FAILED, "run": {**FAILED["run"], "state": "success"}, "jobs": []}
        text, status = cicd_background.format_outcome("7", ok, 3)
        self.assertEqual(status, bg.STATUS_DONE)
        self.assertNotIn("logs", text)


if __name__ == "__main__":
    unittest.main()
