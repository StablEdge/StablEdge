"""`conversation(action="create")` 的确认门：每次必问、只能单次放行、拒绝/超时带错误码。

新建对话等于「再派一个会自己干活的 Agent」，用户必须当场点头。这层接线一旦漂移，
最坏的两种结果都不会有别的测试兜住：完全访问档悄悄放行、或者「本轮全部允许」把它
顺带买断（之后模型就能连着建对话而不再询问）。
"""

from __future__ import annotations

import json
import unittest
from unittest.mock import AsyncMock, patch

from app.agent.nodes.tool_confirm import confirm_before_run
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.tools.conversation_constants import (
    CONVERSATION_CREATE_ACTION_NAME,
    CONVERSATION_CREATE_APPROVAL_KIND,
    CONVERSATION_CREATE_DECLINED,
    CONVERSATION_CREATE_TIMEOUT,
    PEER_GATEWAY_FAILED,
)

_PROXY = "app.tools.conversation_create_target.RustSecurityProxy"
TARGET_OK = {
    "ok": True,
    "workspace_uuid": "ws-2",
    "workspace_name": "报表",
    "source_workspace_uuid": "ws-1",
    "source_workspace_name": "主项目",
    "cross_project": True,
}

CREATE_ARGS = {"action": "create", "title": "整理会议纪要", "message": "把今天的会议纪要整理成待办"}


async def _run(args: dict, metadata: dict, outcome: ApprovalOutcome) -> tuple[str, dict]:
    captured: dict = {}

    async def _answer(**kwargs) -> ApprovalOutcome:
        captured.update(kwargs)
        return outcome

    with patch.object(permission_manager, "request_approval_outcome", _answer):
        result = await confirm_before_run("conversation", args, "c1", metadata, {"metadata": {}})
    return result.blocked_message, captured


class ConversationCreateConfirmationTests(unittest.IsolatedAsyncioTestCase):
    async def test_asks_even_when_agent_safety_confirmation_is_off(self) -> None:
        """完全访问档（总开关关闭）也弹卡：确认卡不看权限档位。"""
        blocked, captured = await _run(
            CREATE_ARGS,
            {"agent_safety_confirmation_enabled": False, "thread_id": "t1"},
            ApprovalOutcome.APPROVED,
        )
        self.assertEqual(blocked, "")
        self.assertEqual(captured["tool_input"]["action_name"], CONVERSATION_CREATE_ACTION_NAME)
        self.assertEqual(captured["tool_input"]["title"], "整理会议纪要")
        self.assertEqual(captured["tool_input"]["message"], "把今天的会议纪要整理成待办")

    async def test_only_single_call_scope(self) -> None:
        _, captured = await _run(
            CREATE_ARGS,
            {"agent_safety_confirmation_enabled": True, "thread_id": "t1"},
            ApprovalOutcome.APPROVED,
        )
        self.assertEqual(captured["event_extra"]["approval_scope"], "single_call")
        self.assertEqual(captured["event_extra"]["kind"], CONVERSATION_CREATE_APPROVAL_KIND)
        self.assertFalse(captured["allow_session_wide"], "不能记成「本次始终允许」")
        self.assertFalse(captured["turn_wide_allowed"], "不能被「本轮全部允许」买断")

    async def test_rejection_reports_its_own_code(self) -> None:
        blocked, _ = await _run(
            CREATE_ARGS,
            {"agent_safety_confirmation_enabled": True, "thread_id": "t1"},
            ApprovalOutcome.REJECTED,
        )
        self.assertIn(f"Error: {CONVERSATION_CREATE_DECLINED}:", blocked)

    async def test_timeout_reports_a_distinct_code(self) -> None:
        blocked, _ = await _run(
            CREATE_ARGS,
            {"agent_safety_confirmation_enabled": True, "thread_id": "t1"},
            ApprovalOutcome.TIMEOUT,
        )
        self.assertIn(f"Error: {CONVERSATION_CREATE_TIMEOUT}:", blocked)

    async def test_unattended_does_not_wait_for_a_card(self) -> None:
        """无人值守没有在场用户：不弹卡，交给工具本体返回 conversation_create_unattended。"""
        blocked, captured = await _run(
            CREATE_ARGS,
            {"agent_safety_confirmation_enabled": True, "thread_id": "t1", "unattended": True},
            ApprovalOutcome.APPROVED,
        )
        self.assertEqual(blocked, "")
        self.assertEqual(captured, {}, "无人值守时不应请求确认")

    async def test_other_conversation_actions_stay_silent(self) -> None:
        """send / reply 不弹卡：只有新建对话越过了「用户已知道的对端」。"""
        blocked, captured = await _run(
            {"action": "send", "thread_id": "thread-b", "message": "你好"},
            {"agent_safety_confirmation_enabled": True, "thread_id": "t1"},
            ApprovalOutcome.APPROVED,
        )
        self.assertEqual(blocked, "")
        self.assertEqual(captured, {})


class ConversationCreateTargetTests(unittest.IsolatedAsyncioTestCase):
    """指定 `workspace` 时：卡上写清目标项目与是否跨项目；解析失败不弹卡。"""

    META = {"agent_safety_confirmation_enabled": True, "thread_id": "t1"}

    async def test_card_names_the_target_project(self) -> None:
        with patch(_PROXY) as factory:
            factory.return_value.peer_create_target = AsyncMock(return_value=TARGET_OK)
            blocked, captured = await _run({**CREATE_ARGS, "workspace": "报表"}, self.META, ApprovalOutcome.APPROVED)
        self.assertEqual(blocked, "")
        factory.return_value.peer_create_target.assert_awaited_once_with({"from_thread_id": "t1", "workspace": "报表"})
        card = captured["tool_input"]
        self.assertEqual(card["target_workspace_name"], "报表")
        self.assertFalse(card["target_is_global"])
        self.assertEqual(card["source_workspace_name"], "主项目")
        self.assertTrue(card["cross_project"])

    async def test_global_target_is_flagged(self) -> None:
        target = {**TARGET_OK, "workspace_uuid": None, "workspace_name": None}
        with patch(_PROXY) as factory:
            factory.return_value.peer_create_target = AsyncMock(return_value=target)
            _, captured = await _run({**CREATE_ARGS, "workspace": "@global"}, self.META, ApprovalOutcome.APPROVED)
        self.assertTrue(captured["tool_input"]["target_is_global"])
        self.assertEqual(captured["tool_input"]["target_workspace_name"], "")

    async def test_without_workspace_the_host_is_not_asked(self) -> None:
        with patch(_PROXY) as factory:
            _, captured = await _run(CREATE_ARGS, self.META, ApprovalOutcome.APPROVED)
        factory.assert_not_called()
        self.assertNotIn("target_workspace_name", captured["tool_input"])

    async def test_unresolved_target_returns_candidates_without_a_card(self) -> None:
        rejected = {
            "ok": False,
            "error": {
                "code": "PEER_WORKSPACE_NOT_FOUND",
                "message": "x",
                "candidates": [{"uuid": "ws-2", "name": "报表"}],
            },
        }
        with patch(_PROXY) as factory:
            factory.return_value.peer_create_target = AsyncMock(return_value=rejected)
            blocked, captured = await _run({**CREATE_ARGS, "workspace": "报"}, self.META, ApprovalOutcome.APPROVED)
        self.assertEqual(captured, {}, "注定失败的调用不该让用户审批")
        self.assertEqual(json.loads(blocked)["error"]["candidates"][0]["uuid"], "ws-2")

    async def test_gateway_failure_blocks_with_a_code(self) -> None:
        with patch(_PROXY) as factory:
            factory.return_value.peer_create_target = AsyncMock(side_effect=RuntimeError("down"))
            blocked, captured = await _run({**CREATE_ARGS, "workspace": "报表"}, self.META, ApprovalOutcome.APPROVED)
        self.assertEqual(captured, {})
        self.assertEqual(json.loads(blocked)["error"]["code"], PEER_GATEWAY_FAILED)


if __name__ == "__main__":
    unittest.main()
