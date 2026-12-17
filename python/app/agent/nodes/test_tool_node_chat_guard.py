"""tool_node Chat 只读守门(纵深防御第 2 层)的单元测试。

bind 层过滤后模型本不应发出写工具调用;本守门防图缓存/子图等路径漏带,
故直接用 `_run_one` 构造"越权调用"验证:拒绝、不执行底层工具、且先于
写前审批分支(不派发任何审批事件)。
"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import patch

from app.agent.constants import CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT, TOOL_RESULT_INVOKED_KEY
from app.agent.nodes import tool_node
from app.agent.nodes.tool_node import _run_one
from app.agent.services import tool_permissions
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT
from app.agent.services.tool_permissions import permission_manager
from app.primitives.messages import ToolMessage
from app.primitives.tools import StructuredTool
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME


def _make_tool(name: str, invoked: list[str]) -> StructuredTool:
    async def _run(**kwargs) -> str:
        invoked.append(name)
        return "ok"

    return StructuredTool.from_function(coroutine=_run, name=name, description="fake")


class ToolNodeChatGuardTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        permission_manager.reset_session()

    def tearDown(self) -> None:
        permission_manager.reset_session()

    async def _drive(
        self,
        tool_name: str,
        args: dict,
        chat_mode: str,
        extra_meta: dict | None = None,
    ) -> tuple[list[str], dict, list[dict]]:
        invoked: list[str] = []
        events: list[dict] = []

        async def _capture(name, data, **_kwargs):  # noqa: ARG001
            events.append({"name": name, "data": data})

        tool_call = {"name": tool_name, "id": "c1", "args": args}
        tool_map = {tool_name: _make_tool(tool_name, invoked)}
        metadata = {"chat_mode": chat_mode, "thread_id": "t1", **(extra_meta or {})}

        with patch.object(tool_permissions, "dispatch", _capture):
            result = await _run_one(tool_call, tool_map, asyncio.Semaphore(1), {"metadata": metadata})
        _msg, tool_result = result
        return invoked, tool_result, [e["data"] for e in events]

    async def test_chat_blocks_write_tool_without_executing(self) -> None:
        invoked, result, events = await self._drive(
            "file_create",
            {"path": "a.txt", "content": "x"},
            MODE_CHAT,
        )
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertIn("Chat 模式", result["output"])
        self.assertIn("file_create", result["output"])
        self.assertEqual(events, [])

    async def test_chat_guard_precedes_safety_confirmation(self) -> None:
        # 安全确认门禁开启时，chat 守门必须先拒绝且不派发确认事件。
        invoked, result, events = await self._drive(
            "file_modify",
            {"path": "a.txt", "old_text": "a", "new_text": "b"},
            MODE_CHAT,
            extra_meta={"agent_safety_confirmation_enabled": True},
        )
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertEqual(events, [])

    async def test_chat_allows_readonly_tool(self) -> None:
        invoked, result, _events = await self._drive("read", {"path": "a.txt"}, MODE_CHAT)
        self.assertEqual(invoked, ["read"])
        self.assertTrue(result["success"])

    async def test_agent_mode_unaffected(self) -> None:
        invoked, result, _events = await self._drive(
            "file_create",
            {"path": "a.txt", "content": "x"},
            MODE_AGENT,
            extra_meta={"agent_safety_confirmation_enabled": False},
        )
        self.assertEqual(invoked, ["file_create"])
        self.assertTrue(result["success"])

    async def test_missing_mode_falls_back_to_agent(self) -> None:
        invoked, result, _events = await self._drive(
            "file_create",
            {"path": "a.txt", "content": "x"},
            "",
            extra_meta={"agent_safety_confirmation_enabled": False},
        )
        self.assertEqual(invoked, ["file_create"])
        self.assertTrue(result["success"])

    async def test_loaded_skill_blocks_unlisted_plugin_worker_without_starting_it(self) -> None:
        invoked, result, events = await self._drive(
            PLUGIN_WORKER_TOOL_NAME,
            {"worker_id": "main", "method": "poster.new", "params": {}},
            MODE_AGENT,
            extra_meta={
                "agent_safety_confirmation_enabled": False,
                "skill_allowed_tools": ["plugin_workspace"],
            },
        )
        self.assertEqual(invoked, [])
        self.assertFalse(result["success"])
        self.assertIn("未授权 plugin_worker", result["output"])
        self.assertEqual(events, [])

    async def test_results_record_whether_the_tool_really_ran(self) -> None:
        _invoked, blocked, _events = await self._drive("file_create", {"path": "a.txt", "content": "x"}, MODE_CHAT)
        _invoked, ran, _events = await self._drive("read", {"path": "a.txt"}, MODE_CHAT)
        self.assertFalse(blocked[TOOL_RESULT_INVOKED_KEY])
        self.assertTrue(ran[TOOL_RESULT_INVOKED_KEY])

    async def test_only_unexecuted_results_are_announced_with_the_history_text(self) -> None:
        events: list[tuple[str, dict]] = []

        async def _capture(name, data, **_kwargs):  # noqa: ARG001
            events.append((name, data))

        executed = [
            (ToolMessage(content="ok", tool_call_id="ran"), {"tool_call_id": "ran", TOOL_RESULT_INVOKED_KEY: True}),
            (ToolMessage(content="拒绝", tool_call_id="gated"), {"tool_call_id": "gated", "tool_name": "subagent"}),
        ]
        trimmed = [
            ToolMessage(content="ok", tool_call_id="ran"),
            ToolMessage(content="拒绝(截断)", tool_call_id="gated"),
        ]
        with patch.object(tool_node, "dispatch", _capture):
            await tool_node._announce_unexecuted_results(executed, trimmed, {})

        self.assertEqual(
            events,
            [(CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT, {"tool": "subagent", "call_id": "gated", "output": "拒绝(截断)"})],
        )


if __name__ == "__main__":
    unittest.main()
