"""mcp_install 工具：preview / commit（批准、拒绝、超时）、无人值守不发请求、错误码映射。"""

from __future__ import annotations

import asyncio
import json
import unittest
from typing import Any
from unittest.mock import AsyncMock, patch

from app.agent.services.mcp_adapter import set_gateway_for_tests
from app.agent.services.tool_permissions import ApprovalOutcome
from app.agent.services.unattended_policy import (
    META_UNATTENDED,
    UNATTENDED_PROFILE_FULL,
    is_tool_allowed_unattended,
)
from app.api.agent import cancel_state
from app.install_approval.constants import APPROVAL_KIND_ABILITY_INSTALL, SOURCE_CONFIG, SUBJECT_MCP
from app.mcp.constants import ROUTE_MCP_INDEX
from app.mcp.errors import (
    LOCAL_MCP_DISABLED,
    LOCAL_MCP_INSTALL_DENIED,
    LOCAL_MCP_INSTALL_FIELD_FORBIDDEN,
    LOCAL_MCP_INSTALL_SECRET_PLAINTEXT,
    LOCAL_MCP_INSTALL_TOKEN_EXPIRED,
    LOCAL_MCP_INSTALL_UNATTENDED_DENIED,
    LOCAL_MCP_POLICY_BLOCKED,
)
from app.mcp.gateway import McpGateway
from app.mcp.install_constants import (
    INSTALL_NOTE_CANCELLED,
    INSTALL_NOTE_NOT_READY,
    INSTALL_NOTE_READY,
    MCP_INSTALL_TOOL_NAME,
    ROUTE_MCP_INSTALL_APPROVAL,
    ROUTE_MCP_INSTALL_COMMIT,
    ROUTE_MCP_INSTALL_PREVIEW,
)
from app.mcp.install_gateway import McpInstallGateway, parse_install_result, set_install_gateway_for_tests
from app.tools import mcp_install
from app.tools.mcp_install import ALL_MCP_INSTALL_TOOLS, McpInstallToolInput, preview_cache, run_commit, run_preview

THREAD = "t1"
TOKEN = "tok-1"
SERVERS = {"fs": {"command": "npx", "args": ["-y", "pkg"], "env": {"GITHUB_TOKEN": "${secret:github}"}}}
HOST_SERVER = {
    "name": "fs",
    "command": "npx",
    "args": ["-y", "pkg"],
    "env_names": ["GITHUB_TOKEN"],
    "risk": ["has_env_secrets"],
}
PREVIEW_OK = {"status": "ok", "preview_token": TOKEN, "servers": [HOST_SERVER]}
COMMIT_OK = {"status": "ok", "written": ["fs"], "enabled": False}


class _FakeHost:
    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        self.calls.append((route, payload))
        return self.responses[route]


class _Base(unittest.TestCase):
    def setUp(self) -> None:
        preview_cache.clear()
        self.host = _FakeHost(
            {
                ROUTE_MCP_INSTALL_PREVIEW: PREVIEW_OK,
                ROUTE_MCP_INSTALL_APPROVAL: {"registered": True},
                ROUTE_MCP_INSTALL_COMMIT: COMMIT_OK,
            }
        )
        set_install_gateway_for_tests(McpInstallGateway(post=self.host.post))

    def tearDown(self) -> None:
        set_install_gateway_for_tests(None)
        preview_cache.clear()

    def commit_calls(self) -> list[tuple[str, dict[str, Any]]]:
        return [call for call in self.host.calls if call[0] == ROUTE_MCP_INSTALL_COMMIT]

    def commit(self, outcome: ApprovalOutcome, token: str = TOKEN, thread_id: str = THREAD) -> tuple[str, AsyncMock]:
        ask = AsyncMock(return_value=outcome)
        with patch.object(mcp_install, "ask_install_approval", ask):
            text = asyncio.run(
                run_commit(
                    thread_id=thread_id,
                    preview_token=token,
                    metadata={"tool_call_id": "c1"},
                    config={},
                    timeout_seconds=30.0,
                )
            )
        return text, ask


class PreviewTests(_Base):
    def test_preview_posts_servers_and_returns_token(self) -> None:
        text = asyncio.run(run_preview(THREAD, SERVERS))
        self.assertEqual(self.host.calls, [(ROUTE_MCP_INSTALL_PREVIEW, {"thread_id": THREAD, "mcp_servers": SERVERS})])
        self.assertEqual(json.loads(text), {"preview_token": TOKEN, "servers": [HOST_SERVER]})

    def test_preview_without_servers_does_not_post(self) -> None:
        text = asyncio.run(run_preview(THREAD, None))
        self.assertTrue(text.startswith("Error: "))
        self.assertEqual(self.host.calls, [])

    def test_preview_error_code_is_passed_to_model(self) -> None:
        self.host.responses[ROUTE_MCP_INSTALL_PREVIEW] = {
            "status": "error",
            "error_code": LOCAL_MCP_INSTALL_SECRET_PLAINTEXT,
            "message": "plaintext secrets are not accepted",
        }
        text = asyncio.run(run_preview(THREAD, SERVERS))
        self.assertEqual(text, f"Error: {LOCAL_MCP_INSTALL_SECRET_PLAINTEXT}: plaintext secrets are not accepted")

    def test_forbidden_field_message_reaches_model_without_retry(self) -> None:
        message = "mcp_install cannot set `fs`.`envFile`: configure it in Abilities › MCP"
        self.host.responses[ROUTE_MCP_INSTALL_PREVIEW] = {
            "status": "error",
            "error_code": LOCAL_MCP_INSTALL_FIELD_FORBIDDEN,
            "message": message,
        }
        text = asyncio.run(run_preview(THREAD, SERVERS))
        self.assertEqual(len(self.host.calls), 1, "no retry")
        self.assertTrue(text.startswith(f"Error: {LOCAL_MCP_INSTALL_FIELD_FORBIDDEN}: {message} "))
        self.assertIn("(retryable=false)", text.splitlines()[0])
        self.assertIs(json.loads(text.splitlines()[1])["error"]["retryable"], False)
        self.assertIsNone(preview_cache.take(TOKEN, THREAD, 0.0))

    def test_json_string_servers_are_parsed(self) -> None:
        parsed = McpInstallToolInput(action_name="x", action="preview", mcp_servers=json.dumps(SERVERS))
        self.assertEqual(parsed.mcp_servers, SERVERS)
        with self.assertRaises(ValueError):
            McpInstallToolInput(action_name="x", action="preview", mcp_servers="not json")


class CommitTests(_Base):
    def setUp(self) -> None:
        super().setUp()
        asyncio.run(run_preview(THREAD, SERVERS))
        self.host.calls.clear()

    def test_approved_commit_sends_once_with_card_payload(self) -> None:
        text, ask = self.commit(ApprovalOutcome.APPROVED)
        approval_id = f"{THREAD}:{MCP_INSTALL_TOOL_NAME}:c1"
        body = {
            "thread_id": THREAD,
            "preview_token": TOKEN,
            "approval": {"approval_id": approval_id, "decision": "once"},
        }
        self.assertEqual(self.commit_calls(), [(ROUTE_MCP_INSTALL_COMMIT, body)])
        payload = ask.await_args.kwargs["payload"]
        self.assertEqual(payload["kind"], APPROVAL_KIND_ABILITY_INSTALL)
        self.assertEqual(payload["subject"], SUBJECT_MCP)
        self.assertEqual(payload["items"][0]["source"], SOURCE_CONFIG)
        self.assertEqual(payload["items"][0]["env_names"], ["GITHUB_TOKEN"])
        self.assertNotIn("${secret:github}", json.dumps(payload))
        self.assertEqual(json.loads(text)["written"], ["fs"])

    def test_rejected_and_timeout_send_deny(self) -> None:
        for outcome in (ApprovalOutcome.REJECTED, ApprovalOutcome.TIMEOUT):
            preview_cache.clear()
            asyncio.run(run_preview(THREAD, SERVERS))
            self.host.calls.clear()
            self.host.responses[ROUTE_MCP_INSTALL_COMMIT] = {
                "status": "error",
                "error_code": LOCAL_MCP_INSTALL_DENIED,
                "message": "the user declined to install these MCP servers",
            }
            text, _ = self.commit(outcome)
            self.assertEqual(self.commit_calls()[0][1]["approval"]["decision"], "deny")
            self.assertTrue(text.startswith(f"Error: {LOCAL_MCP_INSTALL_DENIED}: "))

    def test_unknown_token_or_other_thread_never_asks(self) -> None:
        text, ask = self.commit(ApprovalOutcome.APPROVED, thread_id="other")
        self.assertTrue(text.startswith(f"Error: {LOCAL_MCP_INSTALL_TOKEN_EXPIRED}: "))
        ask.assert_not_awaited()
        text, ask = self.commit(ApprovalOutcome.APPROVED, token="nope")
        self.assertTrue(text.startswith(f"Error: {LOCAL_MCP_INSTALL_TOKEN_EXPIRED}: "))
        self.assertEqual(self.host.calls, [])

    def test_token_is_single_use_in_cache(self) -> None:
        self.commit(ApprovalOutcome.APPROVED)
        text, _ = self.commit(ApprovalOutcome.APPROVED)
        self.assertTrue(text.startswith(f"Error: {LOCAL_MCP_INSTALL_TOKEN_EXPIRED}: "))


class CommitReceiptTests(_Base):
    """获批写入后的三种回执：已可用 / 还没启用 / 用户停止。"""

    def setUp(self) -> None:
        super().setUp()
        asyncio.run(run_preview(THREAD, SERVERS))
        self.index_calls: list[dict[str, Any]] = []
        self.addCleanup(set_gateway_for_tests, None)

    async def _index(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        assert route == ROUTE_MCP_INDEX
        self.index_calls.append(payload)
        return {"servers": [{"name": "fs", "description": "files"}], "catalog_version": 1}

    def test_ready_receipt_after_user_enables(self) -> None:
        set_gateway_for_tests(McpGateway(post=self._index))
        receipt = json.loads(self.commit(ApprovalOutcome.APPROVED)[0])
        self.assertEqual(self.index_calls, [{"thread_id": THREAD}])
        self.assertEqual((receipt["enabled"], receipt["available_now"]), (True, ["fs"]))
        self.assertEqual(receipt["note"], INSTALL_NOTE_READY.format(servers="fs"))

    def test_not_ready_receipt_when_host_index_is_unavailable(self) -> None:
        set_gateway_for_tests(McpGateway(base_url=""))
        receipt = json.loads(self.commit(ApprovalOutcome.APPROVED)[0])
        self.assertEqual((receipt["enabled"], receipt["not_enabled_yet"]), (False, ["fs"]))
        self.assertEqual(receipt["note"], INSTALL_NOTE_NOT_READY.format(servers="fs"))
        self.assertEqual(receipt["how_to_use"], ['tool_search "server:fs" → call_deferred_tool'])

    def test_cancelled_receipt_when_turn_is_stopped(self) -> None:
        set_gateway_for_tests(McpGateway(post=self._index))
        stopped = asyncio.Event()
        stopped.set()
        cancel_state._stream_cancel_events[THREAD] = stopped
        self.addCleanup(cancel_state._stream_cancel_events.pop, THREAD, None)
        receipt = json.loads(self.commit(ApprovalOutcome.APPROVED)[0])
        self.assertEqual(self.index_calls, [], "stopped turn sends no index request")
        self.assertEqual(receipt["note"], INSTALL_NOTE_CANCELLED.format(servers="fs"))


class UnattendedTests(_Base):
    def test_unattended_tool_call_never_posts(self) -> None:
        tool = ALL_MCP_INSTALL_TOOLS[0]
        for action in ("preview", "commit"):
            text = asyncio.run(
                tool.ainvoke(
                    {"action_name": "x", "action": action, "mcp_servers": SERVERS, "preview_token": TOKEN},
                    config={"metadata": {META_UNATTENDED: True}},
                )
            )
            self.assertTrue(text.startswith(f"Error: {LOCAL_MCP_INSTALL_UNATTENDED_DENIED}: "))
        self.assertEqual(self.host.calls, [])

    def test_unattended_policy_rejects_mcp_install(self) -> None:
        allowed = is_tool_allowed_unattended(
            MCP_INSTALL_TOOL_NAME, UNATTENDED_PROFILE_FULL, [MCP_INSTALL_TOOL_NAME], {"action": "preview"}
        )
        self.assertFalse(allowed)


class ErrorMappingTests(unittest.TestCase):
    def test_parse_error_and_unknown_status(self) -> None:
        result = parse_install_result({"status": "error", "error_code": LOCAL_MCP_POLICY_BLOCKED, "message": "m"})
        self.assertEqual((result.ok, result.code, result.message), (False, LOCAL_MCP_POLICY_BLOCKED, "m"))
        self.assertFalse(parse_install_result({"status": "weird"}).ok)
        self.assertFalse(parse_install_result("x").ok)

    def test_host_unavailable_maps_to_disabled(self) -> None:
        set_install_gateway_for_tests(McpInstallGateway(base_url=""))
        try:
            text = asyncio.run(run_preview(THREAD, SERVERS))
        finally:
            set_install_gateway_for_tests(None)
        self.assertTrue(text.startswith(f"Error: {LOCAL_MCP_DISABLED}"))


if __name__ == "__main__":
    unittest.main()
