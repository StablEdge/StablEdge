"""确认门如实声明放行范围：`session_key` 说清买断哪一类，`turn_wide_allowed`
说清该类能否被「本轮全部允许」顺带买断。

这层接线一旦漂移，用户点了总放行仍会被反复打断（记账键对不上），或者装技能被
一次总放行悄悄买断（风险档越界）——两个方向都不会有别的测试兜住。
"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.file_approval import FILE_EDIT_KIND
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.skills.constants import SKILL_INSTALL_ACTION_COMMIT, SKILL_INSTALL_TOOL_NAME
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME


class TurnWideScopeWiringTests(unittest.IsolatedAsyncioTestCase):
    async def _capture(self, tool_name: str, args: dict) -> dict:
        """跑一次确认门，拒绝掉审批，返回传给 request_approval 的入参。"""
        captured: dict = {}

        async def _deny(**kwargs) -> ApprovalOutcome:
            captured.update(kwargs)
            return ApprovalOutcome.REJECTED

        with patch.object(permission_manager, "request_approval_outcome", _deny):
            await confirm_before_run(
                tool_name,
                args,
                "c1",
                {"agent_safety_confirmation_enabled": True, "thread_id": "t1"},
                {"metadata": {}},
            )
        return captured

    async def test_file_write_family_shares_one_key_and_allows_turn_wide(self) -> None:
        captured = await self._capture(
            "file_modify",
            {"path": "/ws/a.ts", "old_text": "a", "new_text": "b"},
        )
        self.assertEqual(captured["session_key"], FILE_EDIT_KIND)
        self.assertTrue(captured["turn_wide_allowed"])

    async def test_shell_execute_allows_turn_wide(self) -> None:
        captured = await self._capture(
            "shell_execute",
            {"command": "npm test", "action_name": "跑测试"},
        )
        self.assertEqual(captured["session_key"], "shell_execute")
        self.assertTrue(captured["turn_wide_allowed"])

    async def test_skill_install_is_excluded_from_turn_wide(self) -> None:
        # 弹卡前要先向宿主登记审批票据；这里只验放行范围的接线，登记视为成功。
        with patch("app.agent.nodes.tool_confirm_skill_install.register_ticket", AsyncMock(return_value="")):
            captured = await self._capture(
                SKILL_INSTALL_TOOL_NAME,
                {"action": SKILL_INSTALL_ACTION_COMMIT, "action_name": "安装技能"},
            )
        self.assertEqual(captured["session_key"], SKILL_INSTALL_TOOL_NAME)
        self.assertFalse(captured["turn_wide_allowed"])

    async def test_plugin_worker_is_excluded_from_turn_wide(self) -> None:
        captured = await self._capture(
            PLUGIN_WORKER_TOOL_NAME,
            {"worker_id": "ocr", "method": "scan", "params": {"path": "page.png"}},
        )
        self.assertEqual(captured["session_key"], PLUGIN_WORKER_TOOL_NAME)
        self.assertFalse(captured["turn_wide_allowed"])
        self.assertEqual(captured["tool_input"]["action_name"], "调用插件 Worker：ocr.scan")
        self.assertEqual(captured["tool_input"]["params"], {"path": "page.png"})

    async def test_builder_shell_keeps_its_own_pacing(self) -> None:
        """Builder 的 shell 档位自管节奏，不并入对话级总放行。"""
        captured = await self._capture_builder_shell()
        self.assertFalse(captured["turn_wide_allowed"])

    async def _capture_builder_shell(self) -> dict:
        captured: dict = {}

        async def _deny(**kwargs) -> ApprovalOutcome:
            captured.update(kwargs)
            return ApprovalOutcome.REJECTED

        with patch.object(permission_manager, "request_approval_outcome", _deny):
            await confirm_before_run(
                "shell_execute",
                {"command": "npm test", "action_name": "跑测试"},
                "c1",
                {
                    "agent_safety_confirmation_enabled": True,
                    "thread_id": "t1",
                    "task_builder": True,
                    "task_builder_shell_policy": "once",
                },
                {"metadata": {}},
            )
        return captured


if __name__ == "__main__":
    unittest.main()
