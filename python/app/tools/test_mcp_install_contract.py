"""跨进程契约：sidecar 真实组出的 install 请求体与宿主夹具一致，且能解析全部响应样本。

夹具：``src-tauri/tests/fixtures/mcp_install_request_samples.json``（Rust 侧见
``src-tauri/src/mcp/install/contract_tests.rs``）。改形状时两边一起改。
"""

from __future__ import annotations

import asyncio
import json
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

from app.agent.services.tool_permissions import ApprovalOutcome
from app.mcp.install_constants import ROUTE_MCP_INSTALL_APPROVAL, ROUTE_MCP_INSTALL_COMMIT, ROUTE_MCP_INSTALL_PREVIEW
from app.mcp.install_gateway import McpInstallGateway, parse_install_result, set_install_gateway_for_tests
from app.tools import mcp_install
from app.tools.mcp_install import preview_cache, run_commit, run_preview

DESKTOP_ROOT = Path(__file__).resolve().parents[3]
FIXTURE = DESKTOP_ROOT / "src-tauri" / "tests" / "fixtures" / "mcp_install_request_samples.json"


def _samples() -> dict[str, Any]:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def _case(group: str, case: str) -> dict[str, Any]:
    return next(item["body"] for item in _samples()[group] if item["case"] == case)


class _Recorder:
    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        self.calls.append((route, payload))
        if route == ROUTE_MCP_INSTALL_PREVIEW:
            return _case("preview_response", "ok")
        if route == ROUTE_MCP_INSTALL_APPROVAL:
            return {"registered": True}
        return _case("commit_response", "ok")


class InstallContractTests(unittest.TestCase):
    def setUp(self) -> None:
        preview_cache.clear()
        self.recorder = _Recorder()
        set_install_gateway_for_tests(McpInstallGateway(post=self.recorder.post))

    def tearDown(self) -> None:
        set_install_gateway_for_tests(None)
        preview_cache.clear()

    def _preview_and_commit(self, outcome: ApprovalOutcome) -> list[tuple[str, dict[str, Any]]]:
        attended = _case("preview", "attended")
        asyncio.run(run_preview(attended["thread_id"], attended["mcp_servers"]))
        with patch.object(mcp_install, "ask_install_approval", AsyncMock(return_value=outcome)):
            asyncio.run(
                run_commit(
                    thread_id=attended["thread_id"],
                    preview_token="<preview_token>",
                    metadata={"tool_call_id": "c1"},
                    config={},
                    timeout_seconds=30.0,
                )
            )
        return self.recorder.calls

    def test_preview_body_matches_fixture(self) -> None:
        calls = self._preview_and_commit(ApprovalOutcome.APPROVED)
        self.assertEqual(calls[0], (ROUTE_MCP_INSTALL_PREVIEW, _case("preview", "attended")))

    def test_commit_bodies_match_fixture(self) -> None:
        for outcome, case in ((ApprovalOutcome.APPROVED, "approved"), (ApprovalOutcome.REJECTED, "denied")):
            preview_cache.clear()
            self.recorder.calls.clear()
            calls = self._preview_and_commit(outcome)
            # Q359：preview 与 commit 之间多一次登记票据；commit 体仍与宿主夹具一致。
            self.assertEqual(calls[1][0], ROUTE_MCP_INSTALL_APPROVAL)
            self.assertEqual(calls[2], (ROUTE_MCP_INSTALL_COMMIT, _case("commit", case)))

    def test_all_response_samples_parse(self) -> None:
        samples = _samples()
        for group in ("preview_response", "commit_response"):
            for item in samples[group]:
                result = parse_install_result(item["body"])
                self.assertEqual(result.ok, item["case"] == "ok", (group, item["case"]))
                if not result.ok:
                    self.assertEqual(result.code, item["body"]["error_code"])
                    self.assertEqual(result.message, item["body"]["message"])


if __name__ == "__main__":
    unittest.main()
