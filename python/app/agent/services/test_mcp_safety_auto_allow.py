"""对话安全档为「不进行安全确认」：宿主直接放行的 MCP 调用不弹卡，finished 帧带自动放行标记；
仍要问时（企业策略 / 用户 ask 规则）卡片带原因。

安全档由宿主判（sidecar 只给 thread_id）；这里用假网关（``McpGateway(post=...)``）替身，
只验证 sidecar 把宿主的 ``safety_auto_allowed`` 原样带到 ``mcp_tool_finished`` 帧上、且不弹确认卡。
"""

from __future__ import annotations

import unittest
from typing import Any
from unittest.mock import patch

from app.agent.eventbus.names import CUSTOM_EVENT_MCP_TOOL_FINISHED
from app.agent.services import mcp_adapter, tool_permissions
from app.agent.services.ability_visibility import CHAT_MODE_METADATA_KEY
from app.agent.services.mcp_approval import card_fields
from app.agent.services.mode_policy import MODE_AGENT
from app.agent.services.tool_permissions import permission_manager
from app.mcp.approval_release_constants import ASK_REASON_KEY, SAFETY_AUTO_ALLOWED_KEY, SERVER_RULE_ALLOWED_KEY
from app.mcp.constants import ROUTE_MCP_CALL
from app.mcp.gateway import McpGateway

MCP_NAME = "mcp__blender__execute_blender_code"
_OK = {
    "status": "ok",
    "content": [{"type": "text", "text": "scene updated"}],
    "structured": None,
    "is_error": False,
    "truncated": False,
}


class SafetyAutoAllowTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []
        self.cards: list[dict[str, Any]] = []
        self.calls: list[dict[str, Any]] = []

        async def _capture(name: str, payload: dict[str, Any], config: Any) -> None:  # noqa: ARG001
            self.events.append((name, payload))

        async def _card(name: str, event: dict[str, Any], **_kwargs) -> None:  # noqa: ARG001
            self.cards.append(event)

        for target, name, value in (
            (mcp_adapter, "emit_custom_event", _capture),
            (tool_permissions, "dispatch", _card),
        ):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.addCleanup(mcp_adapter.set_gateway_for_tests, None)
        permission_manager.reset_session()

    def use_host(self, response: dict[str, Any]) -> None:
        async def post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
            if route != ROUTE_MCP_CALL:
                return {}
            self.calls.append(payload)
            return dict(response)

        mcp_adapter.set_gateway_for_tests(McpGateway(post=post))

    async def call(self) -> str:
        metadata = {"thread_id": "t1", "tool_call_id": "c1", CHAT_MODE_METADATA_KEY: MODE_AGENT}
        return await mcp_adapter.call_mcp(MCP_NAME, {"code": "x"}, metadata, {"metadata": metadata})

    def finished(self) -> dict[str, Any]:
        return next(payload for name, payload in self.events if name == CUSTOM_EVENT_MCP_TOOL_FINISHED)

    async def test_host_auto_allow_runs_once_without_a_card_and_marks_the_frame(self) -> None:
        self.use_host({**_OK, SAFETY_AUTO_ALLOWED_KEY: True})
        output = await self.call()
        self.assertIn("scene updated", output)
        self.assertEqual((len(self.calls), self.cards), (1, []))
        self.assertEqual(self.finished()["status"], "ok")
        self.assertIs(self.finished()[SAFETY_AUTO_ALLOWED_KEY], True)

    async def test_ordinary_results_carry_no_auto_allow_mark(self) -> None:
        self.use_host(dict(_OK))
        await self.call()
        self.assertNotIn(SAFETY_AUTO_ALLOWED_KEY, self.finished())
        self.assertNotIn(SERVER_RULE_ALLOWED_KEY, self.finished())

    async def test_server_rule_allow_marks_the_frame(self) -> None:
        """服务器级「始终允许」放行：不弹卡，finished 帧带 ``server_rule_allowed``（工具卡标「按服务器放行」）。"""
        self.use_host({**_OK, SERVER_RULE_ALLOWED_KEY: True, SAFETY_AUTO_ALLOWED_KEY: "yes"})
        await self.call()
        self.assertEqual((len(self.calls), self.cards), (1, []))
        self.assertIs(self.finished()[SERVER_RULE_ALLOWED_KEY], True)
        self.assertNotIn(SAFETY_AUTO_ALLOWED_KEY, self.finished())


class AskReasonCardTests(unittest.TestCase):
    _CARD = {"server": "blender", "tool": "mcp__blender__look", "choices": ["once", "deny"]}

    def test_known_reasons_reach_the_card(self) -> None:
        for reason in ("user_ask_rule", "policy_ask", "server_requires"):
            self.assertEqual(card_fields({**self._CARD, ASK_REASON_KEY: reason})[ASK_REASON_KEY], reason)

    def test_unknown_or_malformed_reasons_are_dropped(self) -> None:
        for reason in ("whatever", {"x": 1}, None):
            self.assertNotIn(ASK_REASON_KEY, card_fields({**self._CARD, ASK_REASON_KEY: reason}))
        self.assertNotIn(ASK_REASON_KEY, card_fields(self._CARD))
