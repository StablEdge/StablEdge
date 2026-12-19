"""cli_install 工具：preview / commit（批准、拒绝、超时）、无人值守不发请求、错误码映射、可能没装完的提示。"""

from __future__ import annotations

import asyncio
import json
import unittest
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx

from app.agent.services.file_approval import TURN_WIDE_EXCLUDED_SESSION_KEYS
from app.agent.services.tool_permissions import ApprovalOutcome
from app.agent.services.unattended_policy import (
    META_UNATTENDED,
    UNATTENDED_PROFILE_FULL,
    is_tool_allowed_unattended,
)
from app.cli.errors import (
    LOCAL_CLI_INSTALL_DENIED,
    LOCAL_CLI_INSTALL_FAILED,
    LOCAL_CLI_INSTALL_TOKEN_EXPIRED,
    LOCAL_CLI_INSTALL_UNATTENDED_DENIED,
)
from app.cli.install_constants import (
    CLI_INSTALL_COMMIT_TIMEOUT_SECONDS,
    CLI_INSTALL_TOOL_NAME,
    PARTIAL_INSTALL_HINT_KEY,
    ROUTE_CLI_INSTALL_APPROVAL,
    ROUTE_CLI_INSTALL_COMMIT,
    ROUTE_CLI_INSTALL_PREVIEW,
)
from app.cli.install_gateway import (
    CliInstallGateway,
    commit_timeout_seconds,
    parse_install_result,
    set_install_gateway_for_tests,
)
from app.install_approval.constants import (
    APPROVAL_KIND_ABILITY_INSTALL,
    CLI_RISKS,
    RISK_NEEDS_ADMIN,
    SOURCE_NPM,
    SOURCE_SYSTEM,
    SUBJECT_CLI,
)
from app.tools import cli_install
from app.tools.cli_install import (
    ALL_CLI_INSTALL_TOOLS,
    NOT_LOCATED_NOTE,
    PARTIAL_INSTALL_HINT_LINE,
    preview_cache,
    run_commit,
    run_preview,
)
from app.tools.deferred_tool_constants import DEFERRED_TOOL_SUMMARIES

THREAD = "t1"
TOKEN = "tok-1"
COMMAND = "C:\\Program Files\\nodejs\\npm.cmd"
ARGS = ["install", "--global", "--no-fund", "--no-audit", "typescript"]
PREVIEW_OK = {
    "status": "ok",
    "preview_token": TOKEN,
    "command": COMMAND,
    "args": ARGS,
    "source": "npm",
    "risk": ["runs_install_scripts"],
}
COMMIT_OK = {"status": "ok", "installed": True, "version": "Version 5.4.2", "path": "C:\\npm\\tsc.cmd"}


class _FakeHost:
    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.calls: list[tuple[str, dict[str, Any], float]] = []

    async def post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        self.calls.append((route, payload, timeout))
        response = self.responses[route]
        if isinstance(response, BaseException):
            raise response
        return response


class _Base(unittest.TestCase):
    def setUp(self) -> None:
        preview_cache.clear()
        self.host = _FakeHost(
            {
                ROUTE_CLI_INSTALL_PREVIEW: PREVIEW_OK,
                ROUTE_CLI_INSTALL_APPROVAL: {"registered": True},
                ROUTE_CLI_INSTALL_COMMIT: COMMIT_OK,
            }
        )
        set_install_gateway_for_tests(CliInstallGateway(post=self.host.post))

    def tearDown(self) -> None:
        set_install_gateway_for_tests(None)
        preview_cache.clear()

    def preview(self) -> str:
        return asyncio.run(run_preview(THREAD, "tsc", "npm", "typescript", None))

    def commit_calls(self) -> list[tuple[str, dict[str, Any], float]]:
        return [call for call in self.host.calls if call[0] == ROUTE_CLI_INSTALL_COMMIT]

    def commit(self, outcome: ApprovalOutcome, token: str = TOKEN, thread_id: str = THREAD) -> tuple[str, AsyncMock]:
        ask = AsyncMock(return_value=outcome)
        with patch.object(cli_install, "ask_install_approval", ask):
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
    def test_preview_posts_fields_and_returns_the_host_plan(self) -> None:
        text = self.preview()
        body = {"thread_id": THREAD, "name": "tsc", "source": "npm", "package": "typescript", "npm_mode": "global"}
        self.assertEqual([(r, p) for r, p, _ in self.host.calls], [(ROUTE_CLI_INSTALL_PREVIEW, body)])
        item = json.loads(text)["item"]
        self.assertEqual((item["command"], item["args"], item["risk"]), (COMMAND, ARGS, ["runs_install_scripts"]))

    def test_npm_mode_is_only_sent_when_given_or_npm(self) -> None:
        asyncio.run(run_preview(THREAD, "http", "pip", "httpie", None))
        self.assertNotIn("npm_mode", self.host.calls[0][1])

    def test_missing_fields_do_not_post(self) -> None:
        text = asyncio.run(run_preview(THREAD, "tsc", None, "typescript", None))
        self.assertTrue(text.startswith(f"Error: {LOCAL_CLI_INSTALL_FAILED}: "))
        self.assertEqual(self.host.calls, [])

    def test_preview_error_code_is_passed_to_model(self) -> None:
        self.host.responses[ROUTE_CLI_INSTALL_PREVIEW] = {
            "status": "error",
            "error_code": LOCAL_CLI_INSTALL_FAILED,
            "message": "package `user/repo` is not accepted",
        }
        text = self.preview()
        self.assertEqual(text, f"Error: {LOCAL_CLI_INSTALL_FAILED}: package `user/repo` is not accepted")


class CommitTests(_Base):
    def setUp(self) -> None:
        super().setUp()
        self.preview()
        self.host.calls.clear()

    def test_approved_commit_sends_once_with_a_single_cli_card_item(self) -> None:
        text, ask = self.commit(ApprovalOutcome.APPROVED)
        approval_id = f"{THREAD}:{CLI_INSTALL_TOOL_NAME}:c1"
        body = {
            "thread_id": THREAD,
            "preview_token": TOKEN,
            "approval": {"approval_id": approval_id, "decision": "once"},
        }
        self.assertEqual(self.commit_calls(), [(ROUTE_CLI_INSTALL_COMMIT, body, CLI_INSTALL_COMMIT_TIMEOUT_SECONDS)])
        payload = ask.await_args.kwargs["payload"]
        self.assertEqual((payload["kind"], payload["subject"]), (APPROVAL_KIND_ABILITY_INSTALL, SUBJECT_CLI))
        self.assertEqual(len(payload["items"]), 1)
        self.assertEqual((payload["items"][0]["source"], payload["items"][0]["env_names"]), (SOURCE_NPM, []))
        self.assertEqual(json.loads(text)["installed"], True)

    def test_commit_timeout_covers_the_host_install_timeout(self) -> None:
        self.assertEqual(CLI_INSTALL_COMMIT_TIMEOUT_SECONDS, 630.0)
        self.assertEqual(commit_timeout_seconds(SOURCE_NPM), CLI_INSTALL_COMMIT_TIMEOUT_SECONDS)
        self.assertEqual(commit_timeout_seconds(""), CLI_INSTALL_COMMIT_TIMEOUT_SECONDS)

    def test_system_source_waits_longer_and_passes_the_host_risks_through(self) -> None:
        """系统包管理器：宿主最长等 1800 秒，请求等得比它久；卡片条目原样带宿主给的来源和风险码。"""
        risks = sorted(CLI_RISKS)
        preview_cache.clear()
        self.host.responses[ROUTE_CLI_INSTALL_PREVIEW] = {**PREVIEW_OK, "source": SOURCE_SYSTEM, "risk": risks}
        asyncio.run(run_preview(THREAD, "rg", SOURCE_SYSTEM, "ripgrep", None))
        self.assertNotIn("npm_mode", self.host.calls[-1][1])
        self.host.calls.clear()
        _, ask = self.commit(ApprovalOutcome.APPROVED)
        self.assertEqual(commit_timeout_seconds(SOURCE_SYSTEM), 1830.0)
        self.assertEqual([call[2] for call in self.commit_calls()], [commit_timeout_seconds(SOURCE_SYSTEM)])
        item = ask.await_args.kwargs["payload"]["items"][0]
        self.assertEqual((item["source"], item["risk"]), (SOURCE_SYSTEM, risks))
        self.assertIn(RISK_NEEDS_ADMIN, item["risk"])

    def test_not_located_install_tells_the_model_to_redetect(self) -> None:
        self.host.responses[ROUTE_CLI_INSTALL_COMMIT] = {"status": "ok", "installed": True, "path": None}
        text, _ = self.commit(ApprovalOutcome.APPROVED)
        self.assertEqual(json.loads(text)["note"], NOT_LOCATED_NOTE)

    def test_rejected_and_timeout_send_deny(self) -> None:
        for outcome in (ApprovalOutcome.REJECTED, ApprovalOutcome.TIMEOUT):
            preview_cache.clear()
            self.preview()
            self.host.calls.clear()
            self.host.responses[ROUTE_CLI_INSTALL_COMMIT] = {
                "status": "error",
                "error_code": LOCAL_CLI_INSTALL_DENIED,
                "message": "the user declined to install `tsc`",
            }
            text, _ = self.commit(outcome)
            self.assertEqual(self.commit_calls()[0][1]["approval"]["decision"], "deny")
            self.assertTrue(text.startswith(f"Error: {LOCAL_CLI_INSTALL_DENIED}: "))

    def test_unknown_token_or_other_thread_never_asks(self) -> None:
        text, ask = self.commit(ApprovalOutcome.APPROVED, thread_id="other")
        self.assertTrue(text.startswith(f"Error: {LOCAL_CLI_INSTALL_TOKEN_EXPIRED}: "))
        ask.assert_not_awaited()
        self.assertEqual(self.host.calls, [])

    def test_host_timeout_result_carries_the_partial_hint(self) -> None:
        self.host.responses[ROUTE_CLI_INSTALL_COMMIT] = {
            "status": "error",
            "error_code": LOCAL_CLI_INSTALL_FAILED,
            "message": "installer timed out after 600s and was stopped",
            PARTIAL_INSTALL_HINT_KEY: True,
        }
        text, _ = self.commit(ApprovalOutcome.APPROVED)
        self.assertTrue(text.startswith(f"Error: {LOCAL_CLI_INSTALL_FAILED}: "))
        self.assertIn(PARTIAL_INSTALL_HINT_LINE, text)

    def test_lost_connection_during_commit_carries_the_partial_hint(self) -> None:
        self.host.responses[ROUTE_CLI_INSTALL_COMMIT] = httpx.ReadTimeout("slow")
        text, _ = self.commit(ApprovalOutcome.APPROVED)
        self.assertIn(PARTIAL_INSTALL_HINT_LINE, text)

    def test_unreachable_host_is_not_a_partial_install(self) -> None:
        self.host.responses[ROUTE_CLI_INSTALL_COMMIT] = httpx.ConnectError("refused")
        text, _ = self.commit(ApprovalOutcome.APPROVED)
        self.assertTrue(text.startswith(f"Error: {LOCAL_CLI_INSTALL_FAILED}: "))
        self.assertNotIn(PARTIAL_INSTALL_HINT_LINE, text)

    def test_cancel_during_commit_propagates(self) -> None:
        self.host.responses[ROUTE_CLI_INSTALL_COMMIT] = asyncio.CancelledError()
        with self.assertRaises(asyncio.CancelledError):
            self.commit(ApprovalOutcome.APPROVED)


class UnattendedAndRegistrationTests(_Base):
    def test_unattended_tool_call_never_posts(self) -> None:
        tool = ALL_CLI_INSTALL_TOOLS[0]
        for action in ("preview", "commit"):
            text = asyncio.run(
                tool.ainvoke(
                    {"action_name": "x", "action": action, "name": "tsc", "source": "npm", "package": "typescript"},
                    config={"metadata": {META_UNATTENDED: True}},
                )
            )
            self.assertTrue(text.startswith(f"Error: {LOCAL_CLI_INSTALL_UNATTENDED_DENIED}: "))
        self.assertEqual(self.host.calls, [])

    def test_policy_and_registries(self) -> None:
        allowed = is_tool_allowed_unattended(
            CLI_INSTALL_TOOL_NAME, UNATTENDED_PROFILE_FULL, [CLI_INSTALL_TOOL_NAME], {"action": "preview"}
        )
        self.assertFalse(allowed)
        self.assertIn(CLI_INSTALL_TOOL_NAME, TURN_WIDE_EXCLUDED_SESSION_KEYS)
        self.assertIn(CLI_INSTALL_TOOL_NAME, DEFERRED_TOOL_SUMMARIES)


class ErrorMappingTests(unittest.TestCase):
    def test_unknown_codes_and_shapes_fold_into_install_failed(self) -> None:
        result = parse_install_result({"status": "error", "error_code": "SOMETHING_ELSE", "message": "m"})
        self.assertEqual((result.ok, result.code, result.message), (False, LOCAL_CLI_INSTALL_FAILED, "m"))
        self.assertEqual(parse_install_result({"status": "weird"}).code, LOCAL_CLI_INSTALL_FAILED)
        self.assertEqual(parse_install_result("x").code, LOCAL_CLI_INSTALL_FAILED)

    def test_host_unavailable_maps_to_install_failed(self) -> None:
        set_install_gateway_for_tests(CliInstallGateway(base_url=""))
        try:
            text = asyncio.run(run_preview(THREAD, "tsc", "npm", "typescript", None))
        finally:
            set_install_gateway_for_tests(None)
        self.assertTrue(text.startswith(f"Error: {LOCAL_CLI_INSTALL_FAILED}: "))
        self.assertNotIn(PARTIAL_INSTALL_HINT_LINE, text)


if __name__ == "__main__":
    unittest.main()
