"""Skill 白名单闸只拦写类调用：白名单之外的只读调用直接放行，不弹确认卡。"""

from __future__ import annotations

import unittest
from typing import Any
from unittest.mock import AsyncMock, patch

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.readonly_calls import is_readonly_call
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.tools.delegate_constants import (
    SUBAGENT_ACTION_BRANCH_CREATE,
    SUBAGENT_ACTION_BRANCH_DELETE,
    SUBAGENT_ACTION_BRANCH_LIST,
    SUBAGENT_ACTION_BRANCH_MERGE,
    SUBAGENT_ACTION_INTEGRATION_APPLY,
    SUBAGENT_ACTION_LIST,
    SUBAGENT_ACTION_MESSAGE,
    SUBAGENT_ACTION_REPLY,
    SUBAGENT_ACTION_RESET,
    SUBAGENT_ACTION_RUN,
    SUBAGENT_ACTION_STEER,
    SUBAGENT_TOOL_NAME,
)

#: 用普通工具名模拟一个声明了 allowed-tools 的 Skill。
_ALLOWLIST = ["skill"]
_WRITE_ALLOWLIST = ["skill", "conversation"]


def _metadata(*, safety: bool = True, allowed: list[str] | None = None) -> dict[str, Any]:
    return {
        "agent_safety_confirmation_enabled": safety,
        "thread_id": "t1",
        "skill_allowed_tools": list(_ALLOWLIST if allowed is None else allowed),
    }


class SkillAllowlistReadonlyTests(unittest.IsolatedAsyncioTestCase):
    async def _cards(self, tool_name: str, args: dict[str, Any], metadata: dict[str, Any]) -> int:
        """跑一次确认门（两种弹卡入口都批准），返回弹卡次数。"""
        skill_card = AsyncMock(return_value=True)
        safety_card = AsyncMock(return_value=ApprovalOutcome.APPROVED)
        with (
            patch.object(permission_manager, "request_approval", skill_card),
            patch.object(permission_manager, "request_approval_outcome", safety_card),
        ):
            result = await confirm_before_run(tool_name, args, "c1", metadata, {"metadata": {}})
        self.assertEqual(result.blocked_message, "")
        return skill_card.await_count + safety_card.await_count

    async def test_subagent_list_and_branch_list_do_not_ask(self) -> None:
        for action in (SUBAGENT_ACTION_LIST, SUBAGENT_ACTION_BRANCH_LIST):
            with self.subTest(action=action):
                self.assertEqual(await self._cards(SUBAGENT_TOOL_NAME, {"action": action}, _metadata()), 0)

    async def test_text_file_read_and_memory_search_do_not_ask(self) -> None:
        calls = [
            ("text_file", {"action": "read", "path": "a.txt"}),
            ("memory", {"action": "search", "query": "x", "scope": "user"}),
            ("conversation", {"action": "search", "query": "x"}),
        ]
        for tool_name, args in calls:
            with self.subTest(tool=tool_name):
                self.assertEqual(await self._cards(tool_name, args, _metadata()), 0)

    async def test_write_calls_still_ask(self) -> None:
        calls = [
            (SUBAGENT_TOOL_NAME, {"action": SUBAGENT_ACTION_RUN, "task": "x"}),
            (SUBAGENT_TOOL_NAME, {"action": SUBAGENT_ACTION_BRANCH_MERGE, "branch": "b"}),
            ("text_file", {"action": "modify", "path": "a.txt", "old_text": "a", "new_text": "b"}),
            ("terminal", {"action": "execute", "command": "git status", "action_name": "看状态"}),
            ("conversation", {"action": "send", "thread_id": "t2", "query": "hi"}),
        ]
        for tool_name, args in calls:
            with self.subTest(tool=tool_name, action=args["action"]):
                self.assertEqual(await self._cards(tool_name, args, _metadata()), 1)

    async def test_allowlisted_write_still_passes_without_card(self) -> None:
        args = {"action": "send", "thread_id": "t2", "query": "hi"}
        self.assertEqual(await self._cards("conversation", args, _metadata(allowed=_WRITE_ALLOWLIST)), 0)

    async def test_safety_off_keeps_behavior(self) -> None:
        calls = [
            (SUBAGENT_TOOL_NAME, {"action": SUBAGENT_ACTION_LIST}),
            (SUBAGENT_TOOL_NAME, {"action": SUBAGENT_ACTION_RUN, "task": "x"}),
            ("conversation", {"action": "send", "thread_id": "t2", "query": "hi"}),
        ]
        for tool_name, args in calls:
            with self.subTest(tool=tool_name, action=args["action"]):
                self.assertEqual(await self._cards(tool_name, args, _metadata(safety=False)), 0)


class ReadonlyCallTests(unittest.TestCase):
    def test_subagent_only_view_actions_are_readonly(self) -> None:
        self.assertTrue(is_readonly_call(SUBAGENT_TOOL_NAME, {"action": SUBAGENT_ACTION_LIST}))
        self.assertTrue(is_readonly_call(SUBAGENT_TOOL_NAME, {"action": SUBAGENT_ACTION_BRANCH_LIST}))
        for action in (
            SUBAGENT_ACTION_RUN,
            SUBAGENT_ACTION_MESSAGE,
            SUBAGENT_ACTION_STEER,
            SUBAGENT_ACTION_REPLY,
            SUBAGENT_ACTION_RESET,
            SUBAGENT_ACTION_BRANCH_CREATE,
            SUBAGENT_ACTION_BRANCH_MERGE,
            SUBAGENT_ACTION_BRANCH_DELETE,
            SUBAGENT_ACTION_INTEGRATION_APPLY,
        ):
            with self.subTest(action=action):
                self.assertFalse(is_readonly_call(SUBAGENT_TOOL_NAME, {"action": action}))

    def test_merged_tools_are_judged_by_action(self) -> None:
        self.assertTrue(is_readonly_call("conversation", {"action": "get"}))
        for action in ("send", "reply", "create"):
            with self.subTest(action=action):
                self.assertFalse(is_readonly_call("conversation", {"action": action}))
        self.assertTrue(is_readonly_call("memory", {"action": "get"}))
        self.assertFalse(is_readonly_call("memory", {"action": "append"}))
        self.assertTrue(is_readonly_call("text_file", {"action": "search"}))
        self.assertFalse(is_readonly_call("text_file", {"action": "create"}))
        self.assertFalse(is_readonly_call("terminal", {"action": "execute"}))

    def test_whole_tool_readonly_and_legacy_names(self) -> None:
        self.assertTrue(is_readonly_call("pdf_read", {}))
        self.assertTrue(is_readonly_call("memory_search", {}))
        self.assertFalse(is_readonly_call("memory_append", {}))
        self.assertFalse(is_readonly_call("shell_execute", {}))


if __name__ == "__main__":
    unittest.main()
