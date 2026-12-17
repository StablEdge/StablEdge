"""unattended_policy 纯判定 + 三个接线点（审批 / 守门 / ask_user）的行为测试。

覆盖设计 §9.2 的核心契约：无人值守绝不阻塞等人——审批入口自动裁决
（不 dispatch、不等待）、白名单外工具越界即拒、ask_user 立即短路。
"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import patch

from app.agent.nodes.tool_node import _run_one
from app.agent.services import tool_permissions
from app.agent.services.tool_permissions import permission_manager
from app.agent.services.unattended_policy import (
    ASK_USER_UNATTENDED_ANSWER,
    META_UNATTENDED,
    META_UNATTENDED_ALLOWED_TOOLS,
    META_UNATTENDED_PROFILE,
    UNATTENDED_PROFILE_FULL,
    UNATTENDED_PROFILE_READ_ONLY,
    UNATTENDED_PROFILE_WORKSPACE_WRITE,
    current_unattended,
    is_tool_allowed_unattended,
    resolve_unattended_profile,
)
from app.primitives.tools import StructuredTool
from app.tools.ask_user_tool import ask_user


class UnattendedDecisionTests(unittest.TestCase):
    def test_legacy_allowed_tool_matches_only_its_consolidated_action(self) -> None:
        self.assertTrue(
            is_tool_allowed_unattended(
                "terminal",
                UNATTENDED_PROFILE_READ_ONLY,
                ["shell_execute"],
                {"action": "execute"},
            )
        )
        self.assertFalse(
            is_tool_allowed_unattended(
                "terminal",
                UNATTENDED_PROFILE_READ_ONLY,
                ["shell_execute"],
                {"action": "kill"},
            )
        )

    def test_profile_resolution_falls_back_to_read_only(self) -> None:
        self.assertEqual(resolve_unattended_profile(None), UNATTENDED_PROFILE_READ_ONLY)
        self.assertEqual(resolve_unattended_profile("bogus"), UNATTENDED_PROFILE_READ_ONLY)
        self.assertEqual(resolve_unattended_profile(UNATTENDED_PROFILE_FULL), UNATTENDED_PROFILE_FULL)

    def test_read_only_profile_allows_only_readonly_tools(self) -> None:
        self.assertTrue(is_tool_allowed_unattended("read", UNATTENDED_PROFILE_READ_ONLY, []))
        self.assertTrue(is_tool_allowed_unattended("grep", UNATTENDED_PROFILE_READ_ONLY, []))
        self.assertFalse(is_tool_allowed_unattended("file_create", UNATTENDED_PROFILE_READ_ONLY, []))
        self.assertFalse(is_tool_allowed_unattended("shell_execute", UNATTENDED_PROFILE_READ_ONLY, []))

    def test_workspace_write_adds_file_tools_but_not_shell(self) -> None:
        self.assertTrue(is_tool_allowed_unattended("file_create", UNATTENDED_PROFILE_WORKSPACE_WRITE, []))
        self.assertTrue(is_tool_allowed_unattended("file_modify", UNATTENDED_PROFILE_WORKSPACE_WRITE, []))
        self.assertFalse(is_tool_allowed_unattended("shell_execute", UNATTENDED_PROFILE_WORKSPACE_WRITE, []))

    def test_explicit_allowlist_and_full_profile_win(self) -> None:
        self.assertTrue(is_tool_allowed_unattended("shell_execute", UNATTENDED_PROFILE_READ_ONLY, ["shell_execute"]))
        self.assertTrue(is_tool_allowed_unattended("shell_execute", UNATTENDED_PROFILE_FULL, []))
        self.assertFalse(is_tool_allowed_unattended("skill_install", UNATTENDED_PROFILE_READ_ONLY, []))
        self.assertTrue(is_tool_allowed_unattended("skill_install", UNATTENDED_PROFILE_READ_ONLY, ["skill_install"]))
        self.assertTrue(is_tool_allowed_unattended("skill_install", UNATTENDED_PROFILE_FULL, []))

    def test_ask_user_always_allowed(self) -> None:
        self.assertTrue(is_tool_allowed_unattended("ask_user", UNATTENDED_PROFILE_READ_ONLY, []))

    def test_peer_messages_need_full_profile_or_allowlist(self) -> None:
        for action in ("send", "reply"):
            call = {"action": action}
            self.assertFalse(is_tool_allowed_unattended("conversation", UNATTENDED_PROFILE_READ_ONLY, [], call))
            self.assertFalse(is_tool_allowed_unattended("conversation", UNATTENDED_PROFILE_WORKSPACE_WRITE, [], call))
            self.assertTrue(is_tool_allowed_unattended("conversation", UNATTENDED_PROFILE_FULL, [], call))
        self.assertTrue(
            is_tool_allowed_unattended("conversation", UNATTENDED_PROFILE_READ_ONLY, [], {"action": "search"})
        )

    def test_chat_mode_allows_peer_actions_but_not_other_writes(self) -> None:
        from app.agent.services.mode_policy import MODE_CHAT, is_tool_allowed
        from app.agent.services.tool_protocol import is_parallel_safe_tool_call, is_readonly_tool_call

        for action in ("send", "reply", "search", "get"):
            self.assertTrue(is_tool_allowed("conversation", MODE_CHAT, tool_input={"action": action}))
        self.assertFalse(is_tool_allowed("conversation", MODE_CHAT, tool_input={"action": "bogus"}))
        self.assertFalse(is_tool_allowed("text_file", MODE_CHAT, tool_input={"action": "create"}))
        for action in ("send", "reply"):
            self.assertFalse(is_readonly_tool_call("conversation", {"action": action}))
            self.assertFalse(is_parallel_safe_tool_call("conversation", {"action": action}))


def _write_tool(invoked: list[str]) -> StructuredTool:
    async def _create(path: str, content: str = "") -> str:
        invoked.append(path)
        return "ok"

    return StructuredTool.from_function(coroutine=_create, name="file_create", description="fake")


def _unattended_config(profile: str, allowed: list[str]) -> dict:
    return {
        "metadata": {
            "agent_safety_confirmation_enabled": True,
            "thread_id": "t1",
            META_UNATTENDED: True,
            META_UNATTENDED_PROFILE: profile,
            META_UNATTENDED_ALLOWED_TOOLS: allowed,
        }
    }


_TOOL_CALL = {"name": "file_create", "id": "c1", "args": {"path": "/ws/a.txt", "content": "x"}}


class UnattendedWiringTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        permission_manager.reset_session()

    def tearDown(self) -> None:
        permission_manager.reset_session()

    async def test_approval_auto_approves_within_profile(self) -> None:
        """workspace-write 档内的 file_create：审批自动通过、不派发事件、立即执行。"""
        invoked: list[str] = []
        events: list[dict] = []

        async def _capture(name, data, **_kwargs):  # noqa: ARG001
            events.append({"name": name})

        with patch.object(tool_permissions, "dispatch", _capture):
            _msg, result = await asyncio.wait_for(
                _run_one(
                    _TOOL_CALL,
                    {"file_create": _write_tool(invoked)},
                    asyncio.Semaphore(1),
                    _unattended_config(UNATTENDED_PROFILE_WORKSPACE_WRITE, []),
                ),
                timeout=5,
            )
        self.assertTrue(result["success"])
        self.assertEqual(invoked, ["/ws/a.txt"])
        self.assertEqual(events, [])  # 无人值守不派发审批事件

    async def test_out_of_profile_tool_is_blocked_immediately(self) -> None:
        """read-only 档下的 file_create：守门直接拒绝，不执行、不等待。"""
        invoked: list[str] = []
        _msg, result = await asyncio.wait_for(
            _run_one(
                _TOOL_CALL,
                {"file_create": _write_tool(invoked)},
                asyncio.Semaphore(1),
                _unattended_config(UNATTENDED_PROFILE_READ_ONLY, []),
            ),
            timeout=5,
        )
        self.assertFalse(result["success"])
        self.assertEqual(invoked, [])
        self.assertIn("无人值守", result["output"])

    async def test_ask_user_short_circuits(self) -> None:
        token = current_unattended.set(True)
        try:
            answer = await asyncio.wait_for(
                ask_user.ainvoke({"question": "选哪个？", "options": [{"label": "A"}, {"label": "B"}]}),
                timeout=5,
            )
        finally:
            current_unattended.reset(token)
        self.assertEqual(answer, ASK_USER_UNATTENDED_ANSWER)


if __name__ == "__main__":
    unittest.main()
