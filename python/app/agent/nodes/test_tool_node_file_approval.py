"""tool_node Agent 执行安全确认分支的批准 / 拒绝路径测试。

覆盖 `_run_one` 在安全确认开启时对 file_modify 的处理：
- 派发的 `tool_permission_request` 事件带 `kind="file_edit"`；
- 用户批准 → 真正执行底层工具，success=True；
- 用户拒绝/超时 → 不执行底层工具，success=False 且回执说明本次工具已取消；
- 总开关关闭 → 不拦截，直接执行。
"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import patch

from app.agent.nodes.tool_node import _run_one
from app.agent.services import tool_permissions
from app.agent.services.file_approval import AGENT_SAFETY_TIMEOUT_SECONDS, session_approval_key
from app.agent.services.tool_permissions import (
    APPROVAL_TIMEOUT_SECONDS,
    ApprovalOutcome,
    permission_manager,
)
from app.primitives.tools import StructuredTool


def _make_tool(invoked: list[str]) -> StructuredTool:
    async def _modify(path: str, old_text: str = "", new_text: str = "") -> str:
        invoked.append(path)
        return "ok"

    return StructuredTool.from_function(coroutine=_modify, name="file_modify", description="fake")


_TOOL_CALL = {
    "name": "file_modify",
    "id": "c1",
    "args": {"path": "/ws/a.ts", "old_text": "a", "new_text": "b"},
}
_APPROVAL_ID = "t1:file_modify:c1"


class ToolNodeFileApprovalTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        permission_manager.reset_session()

    def tearDown(self) -> None:
        permission_manager.reset_session()

    async def _drive(self, enabled: bool, approved: bool | None) -> tuple[list[str], dict, list[dict]]:
        """跑一次 `_run_one`；approved 非 None 时在事件派发后回传审批结果。"""
        invoked: list[str] = []
        events: list[dict] = []

        async def _capture(name, data, **_kwargs):  # noqa: ARG001
            events.append({"name": name, "data": data})

        tool_map = {"file_modify": _make_tool(invoked)}
        config = {"metadata": {"agent_safety_confirmation_enabled": enabled, "thread_id": "t1"}}

        with patch.object(tool_permissions, "dispatch", _capture):
            task = asyncio.create_task(_run_one(_TOOL_CALL, tool_map, asyncio.Semaphore(1), config))
            if approved is not None:
                for _ in range(200):
                    if _APPROVAL_ID in permission_manager._pending:
                        break
                    await asyncio.sleep(0.005)
                permission_manager.submit_approval(_APPROVAL_ID, approved)
            _msg, result = await task
        return invoked, result, [e["data"] for e in events]

    async def test_review_approve_executes_tool(self) -> None:
        invoked, result, events = await self._drive(enabled=True, approved=True)
        self.assertEqual(invoked, ["/ws/a.ts"])
        self.assertTrue(result["success"])
        self.assertEqual(result["output"], "ok")
        # 事件标记为 file_edit，供前端用编辑器 diff 渲染。
        self.assertTrue(any(e.get("kind") == "file_edit" for e in events))

    async def test_review_reject_skips_tool(self) -> None:
        invoked, result, _events = await self._drive(enabled=True, approved=False)
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertIn("拒绝", result["output"])

    async def test_disabled_safety_runs_without_approval(self) -> None:
        invoked, result, events = await self._drive(enabled=False, approved=None)
        self.assertEqual(invoked, ["/ws/a.ts"])
        self.assertTrue(result["success"])
        # 总开关关闭不应派发任何审批事件。
        self.assertEqual(events, [])

    async def test_safety_timeout_uses_per_call_timeout_without_changing_global(self) -> None:
        invoked: list[str] = []
        captured: dict = {}

        async def _timeout(**kwargs):
            captured.update(kwargs)
            return ApprovalOutcome.TIMEOUT

        tool_map = {"file_modify": _make_tool(invoked)}
        config = {"metadata": {"agent_safety_confirmation_enabled": True, "thread_id": "t1"}}
        with patch.object(permission_manager, "request_approval_outcome", _timeout):
            _msg, result = await _run_one(_TOOL_CALL, tool_map, asyncio.Semaphore(1), config)
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertIn("超时", result["output"])
        self.assertEqual(captured["timeout_seconds"], AGENT_SAFETY_TIMEOUT_SECONDS)
        self.assertEqual(APPROVAL_TIMEOUT_SECONDS, 60)

    async def test_session_wide_approval_is_scoped_to_thread(self) -> None:
        events: list[dict] = []

        async def _capture(name, data, **_kwargs):  # noqa: ARG001
            events.append({"name": name, "data": data})

        with patch.object(tool_permissions, "dispatch", _capture):
            first = asyncio.create_task(
                permission_manager.request_approval(
                    approval_id="t1:file_modify:c1",
                    tool_name="file_modify",
                    tool_input={},
                    config={"metadata": {}},
                )
            )
            for _ in range(200):
                if "t1:file_modify:c1" in permission_manager._pending:
                    break
                await asyncio.sleep(0.005)
            permission_manager.submit_approval_with_tool(
                "t1:file_modify:c1",
                approved=True,
                tool_name="file_modify",
                session_wide=True,
            )
            self.assertTrue(await first)

            self.assertTrue(
                await permission_manager.request_approval(
                    approval_id="t1:file_modify:c2",
                    tool_name="file_modify",
                    tool_input={},
                    config={"metadata": {}},
                )
            )
            self.assertEqual(len(events), 1)

            second_thread = asyncio.create_task(
                permission_manager.request_approval(
                    approval_id="t2:file_modify:c3",
                    tool_name="file_modify",
                    tool_input={},
                    config={"metadata": {}},
                )
            )
            for _ in range(200):
                if "t2:file_modify:c3" in permission_manager._pending:
                    break
                await asyncio.sleep(0.005)
            self.assertEqual(len(events), 2)
            permission_manager.submit_approval_with_tool(
                "t2:file_modify:c3",
                approved=False,
                tool_name="file_modify",
            )
            self.assertFalse(await second_thread)

    async def test_one_call_asks_once_even_when_skill_whitelist_applies(self) -> None:
        """安全确认与技能白名单是两道门，但同一次调用只能问用户一次。"""
        invoked: list[str] = []
        events: list[dict] = []

        async def _capture(name, data, **_kwargs):  # noqa: ARG001
            events.append({"name": name, "data": data})

        tool_map = {"file_modify": _make_tool(invoked)}
        config = {
            "metadata": {
                "agent_safety_confirmation_enabled": True,
                "thread_id": "t1",
                # 技能限定了工具面，且 file_modify 不在其中 —— 第二道门的触发条件。
                "skill_allowed_tools": ["read"],
            }
        }

        with patch.object(tool_permissions, "dispatch", _capture):
            task = asyncio.create_task(_run_one(_TOOL_CALL, tool_map, asyncio.Semaphore(1), config))
            for _ in range(200):
                if _APPROVAL_ID in permission_manager._pending:
                    break
                await asyncio.sleep(0.005)
            permission_manager.submit_approval(_APPROVAL_ID, True)
            _msg, result = await asyncio.wait_for(task, timeout=5)

        self.assertEqual(invoked, ["/ws/a.ts"])
        self.assertTrue(result["success"])
        self.assertEqual(len(events), 1)

    async def test_session_wide_covers_whole_file_write_family(self) -> None:
        """「本次始终允许」按确认类别记账：批过改文件，建文件不再问，跑命令仍要问。"""
        events: list[dict] = []

        async def _capture(name, data, **_kwargs):  # noqa: ARG001
            events.append({"name": name, "data": data})

        def _ask(tool_name: str, call_id: str) -> asyncio.Task[bool]:
            return asyncio.create_task(
                permission_manager.request_approval(
                    approval_id=f"t1:{tool_name}:{call_id}",
                    tool_name=tool_name,
                    tool_input={},
                    config={"metadata": {}},
                    session_key=session_approval_key(tool_name),
                )
            )

        async def _wait_pending(approval_id: str) -> None:
            for _ in range(200):
                if approval_id in permission_manager._pending:
                    return
                await asyncio.sleep(0.005)

        with patch.object(tool_permissions, "dispatch", _capture):
            first = _ask("file_modify", "c1")
            await _wait_pending("t1:file_modify:c1")
            permission_manager.submit_approval_with_tool(
                "t1:file_modify:c1",
                approved=True,
                tool_name="file_modify",
                session_wide=True,
            )
            self.assertTrue(await first)

            self.assertTrue(await _ask("file_create", "c2"))
            self.assertEqual(len(events), 1)

            shell = _ask("shell_execute", "c3")
            await _wait_pending("t1:shell_execute:c3")
            self.assertEqual(len(events), 2)
            permission_manager.submit_approval_with_tool(
                "t1:shell_execute:c3",
                approved=False,
                tool_name="shell_execute",
            )
            self.assertFalse(await shell)


def _make_shell_tool(invoked: list[str]) -> StructuredTool:
    async def _execute(command: str, action_name: str) -> str:
        invoked.append(command)
        return "ok"

    return StructuredTool.from_function(coroutine=_execute, name="shell_execute", description="fake")


_WRITE_CMD = "echo x > a.txt"
_READ_CMD = "Get-ChildItem"
_SHELL_APPROVAL_ID = "t1:shell_execute:c2"


class ToolNodeShellWriteApprovalTests(unittest.IsolatedAsyncioTestCase):
    """review 档下 shell_execute 写盘命令同样要过审批（堵绕过 file_* 审批的口子）。"""

    def setUp(self) -> None:
        permission_manager.reset_session()

    def tearDown(self) -> None:
        permission_manager.reset_session()

    async def _drive(self, enabled: bool, command: str, approved: bool | None) -> tuple[list[str], dict, list[dict]]:
        invoked: list[str] = []
        events: list[dict] = []

        async def _capture(name, data, **_kwargs):  # noqa: ARG001
            events.append({"name": name, "data": data})

        tool_call = {
            "name": "shell_execute",
            "id": "c2",
            "args": {"command": command, "action_name": "运行命令"},
        }
        tool_map = {"shell_execute": _make_shell_tool(invoked)}
        config = {"metadata": {"agent_safety_confirmation_enabled": enabled, "thread_id": "t1"}}

        with patch.object(tool_permissions, "dispatch", _capture):
            task = asyncio.create_task(_run_one(tool_call, tool_map, asyncio.Semaphore(1), config))
            if approved is not None:
                for _ in range(200):
                    if _SHELL_APPROVAL_ID in permission_manager._pending:
                        break
                    await asyncio.sleep(0.005)
                permission_manager.submit_approval(_SHELL_APPROVAL_ID, approved)
            _msg, result = await task
        return invoked, result, [e["data"] for e in events]

    async def test_review_write_cmd_approve_executes(self) -> None:
        invoked, result, events = await self._drive(True, _WRITE_CMD, approved=True)
        self.assertEqual(invoked, [_WRITE_CMD])
        self.assertTrue(result["success"])
        # 无文本 diff，走通用确认卡（不带 file_edit kind）。
        self.assertFalse(any(e.get("kind") == "file_edit" for e in events))

    async def test_review_write_cmd_reject_skips(self) -> None:
        invoked, result, _events = await self._drive(True, _WRITE_CMD, approved=False)
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertIn("拒绝", result["output"])

    async def test_non_code_readonly_cmd_runs_without_approval(self) -> None:
        invoked, result, events = await self._drive(True, _READ_CMD, approved=None)
        self.assertEqual(invoked, [_READ_CMD])
        self.assertTrue(result["success"])
        self.assertEqual(events, [])

    async def test_disabled_safety_write_cmd_runs_without_approval(self) -> None:
        invoked, result, events = await self._drive(False, _WRITE_CMD, approved=None)
        self.assertEqual(invoked, [_WRITE_CMD])
        self.assertTrue(result["success"])
        self.assertEqual(events, [])

    async def test_git_cmd_requires_approval(self) -> None:
        invoked, result, events = await self._drive(True, "git status", approved=True)
        self.assertEqual(invoked, ["git status"])
        self.assertTrue(result["success"])
        self.assertTrue(events)

    async def test_non_file_tool_requires_action_name(self) -> None:
        invoked: list[str] = []
        tool_call = {"name": "shell_execute", "id": "c2", "args": {"command": "git status"}}
        tool_map = {"shell_execute": _make_shell_tool(invoked)}
        config = {"metadata": {"agent_safety_confirmation_enabled": True, "thread_id": "t1"}}
        _msg, result = await _run_one(tool_call, tool_map, asyncio.Semaphore(1), config)
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertIn("action_name", result["output"])


if __name__ == "__main__":
    unittest.main()
