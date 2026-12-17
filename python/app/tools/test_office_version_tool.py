from __future__ import annotations

import json
import unittest
from unittest.mock import AsyncMock, patch

from pydantic import ValidationError

from app.runtime.context import current_thread_id, current_tool_call_id
from app.tools.office_version_tool import office_version
from app.tools.shell_tool import (
    ALL_SHELL_TOOLS,
    SHELL_EXECUTE_MAX_TIMEOUT_SECONDS,
    TerminalInput,
    terminal,
)


class OfficeVersionToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_checkpoint_uses_security_proxy(self) -> None:
        proxy = AsyncMock()
        proxy.office_version_record = AsyncMock(return_value={"versionId": "v1"})
        token = current_thread_id.set("thread-1")
        try:
            with patch("app.tools.office_version_tool._proxy", return_value=proxy):
                result = await office_version.ainvoke(
                    {
                        "action": "checkpoint",
                        "path": "deck.pptx",
                        "action_name": "测试版本",
                        "version_id": "",
                    }
                )
        finally:
            current_thread_id.reset(token)

        self.assertEqual(json.loads(result)["versionId"], "v1")
        proxy.office_version_record.assert_awaited_once_with(
            path="deck.pptx",
            thread_id="thread-1",
            tool_name="office_version",
            action_name="测试版本",
        )

    async def test_restore_requires_version_id(self) -> None:
        token = current_thread_id.set("thread-1")
        try:
            result = await office_version.ainvoke(
                {
                    "action": "restore",
                    "path": "deck.pptx",
                    "action_name": "恢复",
                    "version_id": "",
                }
            )
        finally:
            current_thread_id.reset(token)

        self.assertIn("version_id is required", result)


class ShellToolThreadTests(unittest.IsolatedAsyncioTestCase):
    async def test_shell_execute_forwards_thread_id(self) -> None:
        proxy = AsyncMock()
        proxy.shell_execute = AsyncMock(return_value={"stdout": "", "stderr": "", "exit_code": 0, "truncated": False})
        token = current_thread_id.set("thread-shell")
        try:
            with patch("app.tools.shell_tool._proxy", return_value=proxy):
                await terminal.ainvoke(
                    {
                        "action": "execute",
                        "command": "python script.py",
                        "timeout": 60,
                        "action_name": "run script",
                    }
                )
        finally:
            current_thread_id.reset(token)

        proxy.shell_execute.assert_awaited_once_with(
            "python script.py",
            60,
            thread_id="thread-shell",
            mode="oneshot",
            shell=None,
            working_directory=None,
            live_id=None,
        )

    async def test_shell_execute_forwards_tool_call_id_as_live_id(self) -> None:
        proxy = AsyncMock()
        proxy.shell_execute = AsyncMock(return_value={"stdout": "", "stderr": "", "exit_code": 0, "truncated": False})
        token = current_tool_call_id.set("call-live-1")
        try:
            with patch("app.tools.shell_tool._proxy", return_value=proxy):
                await terminal.ainvoke({"action": "execute", "command": "npm test", "action_name": "run tests"})
        finally:
            current_tool_call_id.reset(token)

        assert proxy.shell_execute.await_args.kwargs["live_id"] == "call-live-1"

    async def test_shell_execute_allows_long_timeout_for_installs(self) -> None:
        proxy = AsyncMock()
        proxy.shell_execute = AsyncMock(return_value={"stdout": "", "stderr": "", "exit_code": 0, "truncated": False})
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            await terminal.ainvoke(
                {
                    "action": "execute",
                    "command": "python -m pip install torch",
                    "timeout": 1800,
                    "action_name": "install dependency",
                }
            )

        proxy.shell_execute.assert_awaited_once_with(
            "python -m pip install torch",
            1800,
            thread_id=None,
            mode="oneshot",
            shell=None,
            working_directory=None,
            live_id=None,
        )

    async def test_shell_execute_caps_extreme_timeout(self) -> None:
        proxy = AsyncMock()
        proxy.shell_execute = AsyncMock(return_value={"stdout": "", "stderr": "", "exit_code": 0, "truncated": False})
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            await terminal.ainvoke(
                {
                    "action": "execute",
                    "command": "python -m pip install torch",
                    "timeout": SHELL_EXECUTE_MAX_TIMEOUT_SECONDS + 1,
                    "action_name": "install dependency",
                }
            )

        proxy.shell_execute.assert_awaited_once_with(
            "python -m pip install torch",
            SHELL_EXECUTE_MAX_TIMEOUT_SECONDS,
            thread_id=None,
            mode="oneshot",
            shell=None,
            working_directory=None,
            live_id=None,
        )

    async def test_shell_execute_persistent_returns_shell_id(self) -> None:
        proxy = AsyncMock()
        proxy.shell_execute = AsyncMock(
            return_value={
                "mode": "persistent",
                "shell_id": "term-1-0",
                "status": "running",
                "recent_output": "starting...",
                "log_path": "/ws/.stabledge/.cache/terminal_log/term-1-0.txt",
            }
        )
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            result = await terminal.ainvoke(
                {
                    "action": "execute",
                    "command": "npm run dev",
                    "action_name": "dev server",
                    "mode": "persistent",
                }
            )

        proxy.shell_execute.assert_awaited_once_with(
            "npm run dev",
            60,
            thread_id=None,
            mode="persistent",
            shell=None,
            working_directory=None,
            live_id=None,
        )
        self.assertIn("term-1-0", result)
        self.assertIn("persistent terminal created", result)

    async def test_shell_execute_forwards_selected_shell(self) -> None:
        proxy = AsyncMock()
        proxy.shell_execute = AsyncMock(return_value={"stdout": "", "stderr": "", "exit_code": 0, "truncated": False})
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            await terminal.ainvoke({"action": "execute", "command": "dir", "action_name": "list", "shell": "cmd"})

        proxy.shell_execute.assert_awaited_once_with(
            "dir",
            60,
            thread_id=None,
            mode="oneshot",
            shell="cmd",
            working_directory=None,
            live_id=None,
        )

    async def test_shell_execute_ignores_unknown_shell(self) -> None:
        proxy = AsyncMock()
        proxy.shell_execute = AsyncMock(return_value={"stdout": "", "stderr": "", "exit_code": 0, "truncated": False})
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            await terminal.ainvoke({"action": "execute", "command": "echo hi", "action_name": "echo", "shell": "fish"})

        proxy.shell_execute.assert_awaited_once_with(
            "echo hi",
            60,
            thread_id=None,
            mode="oneshot",
            shell=None,
            working_directory=None,
            live_id=None,
        )


class ShellSessionToolTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        from app.tools.shell_tool import _SHELL_WAIT_CURSORS

        _SHELL_WAIT_CURSORS.clear()

    async def test_shell_wait_reports_match_and_delta(self) -> None:
        proxy = AsyncMock()
        proxy.terminal_wait = AsyncMock(
            return_value={
                "status": "running",
                "exit_code": None,
                "output_delta": "Listening on 3000",
                "matched": True,
                "completed": False,
                "cursor": 42,
            }
        )
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            result = await terminal.ainvoke(
                {
                    "action": "wait",
                    "shell_id": "term-1-0",
                    "timeout": 20,
                    "pattern": "Listening",
                }
            )

        proxy.terminal_wait.assert_awaited_once_with(
            "term-1-0", 20, pattern="Listening", from_cursor=0, until=None, thread_id=None
        )
        self.assertIn("pattern matched", result)
        self.assertIn("cursor: 42", result)
        self.assertIn("Listening on 3000", result)

    async def test_shell_wait_caps_timeout(self) -> None:
        proxy = AsyncMock()
        proxy.terminal_wait = AsyncMock(
            return_value={"status": "running", "output_delta": "", "matched": False, "cursor": 5}
        )
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            await terminal.ainvoke(
                {
                    "action": "wait",
                    "shell_id": "term-1-0",
                    "timeout": SHELL_EXECUTE_MAX_TIMEOUT_SECONDS + 100,
                }
            )

        proxy.terminal_wait.assert_awaited_once_with(
            "term-1-0",
            SHELL_EXECUTE_MAX_TIMEOUT_SECONDS,
            pattern=None,
            from_cursor=0,
            until=None,
            thread_id=None,
        )

    async def test_shell_wait_until_command_done_reports_exit_code_or_why_it_is_still_waiting(self) -> None:
        proxy = AsyncMock()
        proxy.terminal_wait = AsyncMock(
            side_effect=[
                {
                    "status": "running",
                    "output_delta": "Successfully installed",
                    "cursor": 30,
                    "command_done": True,
                    "command_exit_code": 0,
                    "command_done_supported": True,
                },
                {"status": "running", "output_delta": "", "cursor": 30, "command_done_supported": True},
                {"status": "running", "output_delta": "", "cursor": 30, "command_done_supported": False},
            ]
        )
        args = {"action": "wait", "shell_id": "term-1-0", "timeout": 300, "until": "command_done"}
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            done = await terminal.ainvoke(args)
            running = await terminal.ainvoke(args)
            unsupported = await terminal.ainvoke(args)

        self.assertEqual(proxy.terminal_wait.await_args_list[0].kwargs["until"], "command_done")
        self.assertIn("command finished, exit_code: 0", done)
        self.assertIn("Successfully installed", done)
        self.assertIn("still running after 300s", running)
        self.assertIn("cannot report when a command finishes", unsupported)

    async def test_shell_wait_pattern_tells_agent_to_stop_when_shell_is_idle(self) -> None:
        proxy = AsyncMock()
        idle = {"status": "running", "output_delta": "", "cursor": 30, "matched": False, "command_done": True}
        hit = {**idle, "matched": True, "output_delta": "READY"}
        proxy.terminal_wait = AsyncMock(side_effect=[{**idle, "command_exit_code": 0}, hit])
        args = {"action": "wait", "shell_id": "term-1-0", "timeout": 60, "pattern": "DONE|error"}
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            missed = await terminal.ainvoke(args)
            matched = await terminal.ainvoke({**args, "pattern": "READY"})

        self.assertIn("command finished, exit_code: 0", missed)
        self.assertIn("stop waiting", missed)
        self.assertRegex(missed, r"\[waited: \d+s\]")
        self.assertIn("[pattern matched]", matched)
        self.assertNotIn("stop waiting", matched)

    async def test_shell_wait_reuses_last_cursor_by_default(self) -> None:
        proxy = AsyncMock()
        proxy.terminal_wait = AsyncMock(
            side_effect=[
                {"status": "running", "output_delta": "first", "matched": False, "cursor": 10},
                {"status": "running", "output_delta": "second", "matched": False, "cursor": 20},
            ]
        )
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            first = await terminal.ainvoke({"action": "wait", "shell_id": "term-1-0", "timeout": 5})
            second = await terminal.ainvoke({"action": "wait", "shell_id": "term-1-0", "timeout": 5})

        self.assertIn("first", first)
        self.assertIn("second", second)
        self.assertEqual(proxy.terminal_wait.await_args_list[0].kwargs["from_cursor"], 0)
        self.assertEqual(proxy.terminal_wait.await_args_list[1].kwargs["from_cursor"], 10)

    async def test_shell_write_and_kill(self) -> None:
        proxy = AsyncMock()
        proxy.terminal_write = AsyncMock(return_value={"success": True})
        proxy.terminal_kill = AsyncMock(return_value={"success": True})
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            write_result = await terminal.ainvoke(
                {
                    "action": "write",
                    "shell_id": "term-1-0",
                    "input": "y",
                    "action_name": "confirm",
                }
            )
            kill_result = await terminal.ainvoke({"action": "kill", "shell_id": "term-1-0", "action_name": "stop"})

        proxy.terminal_write.assert_awaited_once_with("term-1-0", "y\n", thread_id=None)
        proxy.terminal_kill.assert_awaited_once_with("term-1-0", thread_id=None)
        self.assertIn("written", write_result)
        self.assertIn("killed", kill_result)

    async def test_shell_write_carries_the_thread_for_focus_grants(self) -> None:
        proxy = AsyncMock()
        proxy.terminal_write = AsyncMock(return_value={"success": True})
        token = current_thread_id.set("thread-focus")
        try:
            with patch("app.tools.shell_tool._proxy", return_value=proxy):
                await terminal.ainvoke(
                    {"action": "write", "shell_id": "term-user", "input": "df -h", "action_name": "查看磁盘"}
                )
        finally:
            current_thread_id.reset(token)

        proxy.terminal_write.assert_awaited_once_with("term-user", "df -h\n", thread_id="thread-focus")

    async def test_shell_read_dispatches_and_remembers_cursor(self) -> None:
        proxy = AsyncMock()
        proxy.terminal_read = AsyncMock(return_value={"status": "running", "cursor": 7, "output": "ready"})
        with patch("app.tools.shell_tool._proxy", return_value=proxy):
            result = await terminal.ainvoke({"action": "read", "shell_id": "term-1-0"})

        proxy.terminal_read.assert_awaited_once_with("term-1-0", thread_id=None)
        self.assertIn("cursor: 7", result)
        self.assertIn("ready", result)


class TerminalSchemaTests(unittest.TestCase):
    def test_exports_only_unified_terminal_tool(self) -> None:
        self.assertEqual([tool.name for tool in ALL_SHELL_TOOLS], ["terminal"])

    def test_schema_is_top_level_discriminated_union(self) -> None:
        schema = TerminalInput.model_json_schema()
        self.assertEqual(schema["discriminator"]["propertyName"], "action")
        self.assertEqual(len(schema["oneOf"]), 5)

    def test_each_action_rejects_unrelated_fields(self) -> None:
        with self.assertRaises(ValidationError):
            TerminalInput.model_validate({"action": "read", "shell_id": "term-1-0", "command": "echo unexpected"})
