"""安装审批卡的放行粒度：只能单次，不进「本次始终允许」/「本轮全部允许」，限时类别是 install。"""

from __future__ import annotations

import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch

from app.agent.nodes.tool_confirm_display import timeout_category
from app.agent.services.card_timeouts import CARD_CATEGORY_INSTALL
from app.agent.services.file_approval import allows_turn_wide
from app.agent.services.tool_permissions import ApprovalOutcome
from app.cli.install_constants import CLI_INSTALL_TOOL_NAME
from app.install_approval import ask
from app.install_approval.constants import SOURCE_CONFIG, SUBJECT_MCP
from app.install_approval.payload import build_payload, item_from_host
from app.issues_gate import session_origin
from app.issues_gate.session_origin import ORIGIN_EXTERNAL, ORIGIN_ISSUE_LINK, ORIGIN_ISSUE_TITLE, SESSION_ORIGIN_FIELD
from app.mcp.install_constants import MCP_INSTALL_TOOL_NAME

SECRET_VALUE = "sk-never-in-card"


class InstallApprovalScopeTests(unittest.TestCase):
    def test_turn_wide_cannot_release_mcp_install(self) -> None:
        self.assertFalse(allows_turn_wide(MCP_INSTALL_TOOL_NAME))

    def test_timeout_category_is_install(self) -> None:
        category = timeout_category(
            MCP_INSTALL_TOOL_NAME,
            {"action": "commit"},
            MCP_INSTALL_TOOL_NAME,
            memory_write=False,
            skill_script=False,
            rule_proposal=False,
        )
        self.assertEqual(category, CARD_CATEGORY_INSTALL)

    def test_request_is_single_call_without_env_values(self) -> None:
        server = {
            "name": "fs",
            "command": "npx",
            "args": ["-y"],
            "env_names": ["GITHUB_TOKEN"],
            "env": {"GITHUB_TOKEN": SECRET_VALUE},
            "risk": [],
        }
        payload = build_payload(SUBJECT_MCP, "tok", [item_from_host(server, SOURCE_CONFIG)])
        request = AsyncMock(return_value=ApprovalOutcome.APPROVED)
        with patch.object(ask.permission_manager, "request_approval_outcome", request):
            outcome = asyncio.run(
                ask.ask_install_approval(
                    tool_name=MCP_INSTALL_TOOL_NAME,
                    payload=payload,
                    approval_id="t:mcp_install:c1",
                    metadata={},
                    config={},
                    timeout_seconds=1.0,
                )
            )
        self.assertEqual(outcome, ApprovalOutcome.APPROVED)
        kwargs = request.await_args.kwargs
        self.assertFalse(kwargs["allow_session_wide"])
        self.assertFalse(kwargs["turn_wide_allowed"])
        self.assertEqual(kwargs["timeout_category"], CARD_CATEGORY_INSTALL)
        self.assertNotIn(SECRET_VALUE, json.dumps(kwargs["tool_input"]))


def _ask_with_host(tool_name: str, reply: object, payload: dict) -> dict:
    """弹卡时宿主 ``/secure/issue/session-origin`` 回 *reply*（异常即请求失败），返回卡片的 tool_input。"""

    async def post(_thread_id: str) -> object:
        if isinstance(reply, BaseException):
            raise reply
        return reply

    request = AsyncMock(return_value=ApprovalOutcome.APPROVED)
    with (
        patch.object(session_origin, "_post", post),
        patch.object(ask.permission_manager, "request_approval_outcome", request),
    ):
        asyncio.run(
            ask.ask_install_approval(
                tool_name=tool_name,
                payload=payload,
                approval_id=f"t:{tool_name}:c1",
                metadata={},
                config={},
                timeout_seconds=1.0,
            )
        )
    return request.await_args.kwargs["tool_input"]


class InstallCardSessionOriginTests(unittest.TestCase):
    """安装审批卡的发起方标注：宿主说 Free 不标；Capped 标并带标题链接；请求失败也标（fail closed）。"""

    def payload(self) -> dict:
        server = {"name": "fs", "command": "npx", "args": [], "env_names": [], "risk": []}
        return build_payload(SUBJECT_MCP, "tok", [item_from_host(server, SOURCE_CONFIG)])

    def test_free_session_is_not_tagged(self) -> None:
        for tool in (CLI_INSTALL_TOOL_NAME, MCP_INSTALL_TOOL_NAME):
            card = _ask_with_host(tool, {ORIGIN_EXTERNAL: False}, self.payload())
            self.assertNotIn(SESSION_ORIGIN_FIELD, card)

    def test_capped_session_is_tagged_with_title_and_link(self) -> None:
        reply = {ORIGIN_EXTERNAL: True, ORIGIN_ISSUE_TITLE: "修登录页", ORIGIN_ISSUE_LINK: "https://a.example/1"}
        for tool in (CLI_INSTALL_TOOL_NAME, MCP_INSTALL_TOOL_NAME):
            card = _ask_with_host(tool, reply, self.payload())
            self.assertEqual(card[SESSION_ORIGIN_FIELD], reply)

    def test_lookup_failure_is_tagged(self) -> None:
        for tool in (CLI_INSTALL_TOOL_NAME, MCP_INSTALL_TOOL_NAME):
            card = _ask_with_host(tool, RuntimeError("HTTP 500"), self.payload())
            self.assertEqual(card[SESSION_ORIGIN_FIELD], {ORIGIN_EXTERNAL: True})

    def test_forged_origin_in_payload_is_dropped(self) -> None:
        forged = {**self.payload(), SESSION_ORIGIN_FIELD: {ORIGIN_EXTERNAL: True, ORIGIN_ISSUE_TITLE: "伪造"}}
        card = _ask_with_host(MCP_INSTALL_TOOL_NAME, {ORIGIN_EXTERNAL: False}, forged)
        self.assertNotIn(SESSION_ORIGIN_FIELD, card)


if __name__ == "__main__":
    unittest.main()
