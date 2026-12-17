"""专注模式高危命令确认：只拦专注对话里的高危终端命令，且逐次确认、不能被总开关关掉。"""

from __future__ import annotations

import unittest
from unittest.mock import patch

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.focus_risk import (
    FOCUS_MODE_METADATA_KEY,
    FOCUS_REMOTE_CONFIRM_SECONDS,
    FOCUS_REMOTE_METADATA_KEY,
    focus_risk_reason,
    high_risk_reason,
    terminal_command_text,
)
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager


class HighRiskPatternTests(unittest.TestCase):
    def test_destructive_commands_are_flagged(self) -> None:
        for command in (
            "rm -rf /var/lib/postgresql/pg_wal/old",
            "sudo systemctl restart postgresql",
            "ssh db-01 'sudo mount -a && sudo systemctl restart postgresql'",
            "Remove-Item C:\\logs -Recurse -Force",
            "DROP TABLE orders;",
            "kubectl delete pod web-1",
            "shutdown -r now",
            "iptables -F",
            "git push origin main --force",
            "taskkill /F /PID 4242",
        ):
            with self.subTest(command=command):
                self.assertTrue(high_risk_reason(command))

    def test_read_only_diagnostics_pass(self) -> None:
        for command in (
            "systemctl status nginx --no-pager",
            "df -h /var/lib/postgresql",
            "tail -n 200 /var/log/app.log",
            "Get-Process | Sort-Object CPU",
            "SELECT count(*) FROM orders",
            "git status",
            "",
        ):
            with self.subTest(command=command):
                self.assertEqual(high_risk_reason(command), "")

    def test_reads_the_command_from_execute_and_write(self) -> None:
        self.assertEqual(terminal_command_text("terminal", {"action": "execute", "command": "ls"}), "ls")
        self.assertEqual(terminal_command_text("terminal", {"action": "write", "input": "df -h"}), "df -h")
        self.assertEqual(terminal_command_text("terminal", {"action": "read", "shell_id": "t"}), "")
        self.assertEqual(terminal_command_text("text_file", {"action": "write", "input": "rm -rf /"}), "")

    def test_only_focus_conversations_are_checked(self) -> None:
        args = {"action": "write", "shell_id": "t", "input": "reboot", "action_name": "重启"}
        self.assertEqual(focus_risk_reason("terminal", args, {}), "")
        self.assertEqual(focus_risk_reason("terminal", args, {FOCUS_MODE_METADATA_KEY: True}), "关机 / 重启")


class FocusRiskGateTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, args: dict, metadata: dict) -> tuple[dict, str]:
        captured: dict = {}

        async def _deny(**kwargs) -> ApprovalOutcome:
            captured.update(kwargs)
            return ApprovalOutcome.REJECTED

        with patch.object(permission_manager, "request_approval_outcome", _deny):
            result = await confirm_before_run("terminal", args, "c1", {"thread_id": "t1", **metadata}, {"metadata": {}})
        return captured, result.blocked_message

    async def test_high_risk_write_asks_every_time_even_with_safety_off(self) -> None:
        captured, blocked = await self._run(
            {"action": "write", "shell_id": "term-1", "input": "sudo systemctl restart nginx", "action_name": "重启"},
            {"agent_safety_confirmation_enabled": False, FOCUS_MODE_METADATA_KEY: True},
        )
        self.assertTrue(blocked)
        self.assertFalse(captured["allow_session_wide"])
        self.assertFalse(captured["turn_wide_allowed"])
        self.assertEqual(captured["event_extra"]["risk_level"], "high")
        self.assertEqual(captured["event_extra"]["risk_reason"], "停止 / 重启服务")
        self.assertLess(captured["timeout_seconds"], FOCUS_REMOTE_CONFIRM_SECONDS)

    async def test_remote_focus_waits_for_the_confirm_code_to_expire(self) -> None:
        captured, _blocked = await self._run(
            {"action": "write", "shell_id": "term-1", "input": "reboot", "action_name": "重启"},
            {FOCUS_MODE_METADATA_KEY: True, FOCUS_REMOTE_METADATA_KEY: True},
        )
        self.assertEqual(captured["timeout_seconds"], FOCUS_REMOTE_CONFIRM_SECONDS)
        self.assertEqual(captured["event_extra"]["timeout_seconds"], FOCUS_REMOTE_CONFIRM_SECONDS)

    async def test_diagnostic_write_runs_without_asking(self) -> None:
        captured, blocked = await self._run(
            {"action": "write", "shell_id": "term-1", "input": "df -h", "action_name": "查看磁盘"},
            {"agent_safety_confirmation_enabled": True, FOCUS_MODE_METADATA_KEY: True},
        )
        self.assertEqual(captured, {})
        self.assertEqual(blocked, "")

    async def test_other_modes_keep_their_existing_rules(self) -> None:
        captured, blocked = await self._run(
            {"action": "write", "shell_id": "term-1", "input": "sudo reboot", "action_name": "重启"},
            {"agent_safety_confirmation_enabled": True},
        )
        self.assertEqual(captured, {})
        self.assertEqual(blocked, "")


if __name__ == "__main__":
    unittest.main()
