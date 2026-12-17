"""Q359：cli_install / mcp_install 弹卡前登记宿主审批票据，commit 带齐核销字段，宿主拒绝原样回给模型且不重试。"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from typing import Any
from unittest.mock import AsyncMock, patch

import httpx
import pytest

from app.agent.services.tool_permissions import ApprovalOutcome
from app.cli.install_constants import (
    CLI_INSTALL_TOOL_NAME,
    ROUTE_CLI_INSTALL_APPROVAL,
    ROUTE_CLI_INSTALL_COMMIT,
    ROUTE_CLI_INSTALL_PREVIEW,
)
from app.cli.install_gateway import CliInstallGateway
from app.cli.install_gateway import set_install_gateway_for_tests as set_cli_gateway
from app.install_approval import ticket
from app.install_approval.rejection import host_rejection, rejection_hint
from app.issues_gate.constants import ISSUE_EXEC_CAP_DENIED
from app.issues_gate.gate_thread import GATE_THREAD_ID_FIELD
from app.mcp.errors import LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED
from app.mcp.install_constants import (
    MCP_INSTALL_TOOL_NAME,
    ROUTE_MCP_INSTALL_APPROVAL,
    ROUTE_MCP_INSTALL_COMMIT,
    ROUTE_MCP_INSTALL_PREVIEW,
)
from app.mcp.install_gateway import McpInstallGateway
from app.mcp.install_gateway import set_install_gateway_for_tests as set_mcp_gateway
from app.runtime.context import current_fs_scope, current_thread_id
from app.tools import cli_install, mcp_install

PARENT = "parent-1"
SUBAGENT_THREAD = "subagent-7"
TOKEN = "tok-1"
CALL = "c1"
TURN = "turn-9"
CLI_PREVIEW = {
    "status": "ok",
    "preview_token": TOKEN,
    "command": "npm.cmd",
    "args": ["install", "--global", "typescript"],
    "source": "npm",
    "risk": [],
}
MCP_PREVIEW = {
    "status": "ok",
    "preview_token": TOKEN,
    "servers": [{"name": "fs", "command": "npx", "args": ["-y", "pkg"], "env_names": [], "risk": []}],
}
NO_RETRY = "不要重试"
CLI_TICKET_CODE = "LOCAL_CLI_INSTALL_APPROVAL_REPLAYED"
MCP_TICKET_CODE = "LOCAL_MCP_INSTALL_APPROVAL_THREAD_MISMATCH"


class _Host:
    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:
        self.calls.append((route, dict(payload)))
        response = self.responses[route]
        if isinstance(response, BaseException):
            raise response
        return response

    def routes(self) -> list[str]:
        return [route for route, _ in self.calls]

    def body(self, route: str) -> dict[str, Any]:
        return next(body for r, body in self.calls if r == route)


def _forbidden(route: str, body: dict[str, Any]) -> httpx.HTTPStatusError:
    """宿主 403 ``GatewayError``（与 Skill ``gate_error`` 同形）。"""
    request = httpx.Request("POST", f"http://127.0.0.1:1{route}")
    response = httpx.Response(403, json=body, request=request)
    return httpx.HTTPStatusError("403", request=request, response=response)


class _Tool:
    def __init__(self, name: str) -> None:
        cli = name == CLI_INSTALL_TOOL_NAME
        self.name = name
        self.module = cli_install if cli else mcp_install
        self.preview_route = ROUTE_CLI_INSTALL_PREVIEW if cli else ROUTE_MCP_INSTALL_PREVIEW
        self.approval_route = ROUTE_CLI_INSTALL_APPROVAL if cli else ROUTE_MCP_INSTALL_APPROVAL
        self.commit_route = ROUTE_CLI_INSTALL_COMMIT if cli else ROUTE_MCP_INSTALL_COMMIT
        self.preview_ok = CLI_PREVIEW if cli else MCP_PREVIEW
        self._gateway: Callable[[Any], CliInstallGateway | McpInstallGateway] = (
            (lambda post: CliInstallGateway(post=post)) if cli else (lambda post: McpInstallGateway(post=post))
        )
        self._set: Callable[[Any], None] = set_cli_gateway if cli else set_mcp_gateway

    def install(self, host: _Host) -> None:
        self._set(self._gateway(host.post))

    def reset(self) -> None:
        self._set(None)
        self.module.preview_cache.clear()

    def preview(self, thread_id: str) -> None:
        if self.name == CLI_INSTALL_TOOL_NAME:
            asyncio.run(cli_install.run_preview(thread_id, "tsc", "npm", "typescript", None))
        else:
            asyncio.run(mcp_install.run_preview(thread_id, {"fs": {"command": "npx", "args": ["-y", "pkg"]}}))

    def commit(self, thread_id: str, metadata: dict[str, Any]) -> tuple[str, AsyncMock]:
        ask = AsyncMock(return_value=ApprovalOutcome.APPROVED)
        with patch.object(self.module, "ask_install_approval", ask):
            text = asyncio.run(
                self.module.run_commit(
                    thread_id=thread_id,
                    preview_token=TOKEN,
                    metadata=metadata,
                    config={},
                    timeout_seconds=1.0,
                )
            )
        return text, ask


@pytest.fixture(params=[CLI_INSTALL_TOOL_NAME, MCP_INSTALL_TOOL_NAME])
def tool(request: pytest.FixtureRequest):
    item = _Tool(request.param)
    item.module.preview_cache.clear()
    yield item
    item.reset()


def _host_for(tool: _Tool, **overrides: Any) -> _Host:
    responses = {
        tool.preview_route: tool.preview_ok,
        tool.approval_route: {"registered": True},
        tool.commit_route: {"status": "ok"},
    }
    responses.update(overrides)
    host = _Host(responses)
    tool.install(host)
    return host


def _metadata() -> dict[str, Any]:
    return {"tool_call_id": CALL, "thread_id": SUBAGENT_THREAD, "parent_thread_id": PARENT, "current_turn_id": TURN}


def test_registration_happens_before_the_card(tool: _Tool) -> None:
    host = _host_for(tool)
    tool.preview(PARENT)
    host.calls.clear()
    seen_at_card: list[list[str]] = []

    async def answer(**_: Any) -> ApprovalOutcome:
        seen_at_card.append(host.routes())
        return ApprovalOutcome.APPROVED

    with patch.object(tool.module, "ask_install_approval", AsyncMock(side_effect=answer)) as ask:
        asyncio.run(
            tool.module.run_commit(
                thread_id=PARENT, preview_token=TOKEN, metadata=_metadata(), config={}, timeout_seconds=1.0
            )
        )
    # 弹卡时已经登记、还没 commit；作答后才 commit。
    assert seen_at_card == [[tool.approval_route]]
    assert host.routes() == [tool.approval_route, tool.commit_route]
    approval_id = f"{PARENT}:{tool.name}:{CALL}"
    assert host.body(tool.approval_route) == {"approval_id": approval_id, "thread_id": PARENT, "preview_token": TOKEN}
    assert ask.await_args.kwargs["approval_id"] == approval_id


def test_commit_carries_approval_thread_turn_and_gate_thread(tool: _Tool) -> None:
    host = _host_for(tool)
    tool.preview(PARENT)
    tokens = (current_thread_id.set(SUBAGENT_THREAD), current_fs_scope.set("wt-scope"))
    try:
        tool.commit(PARENT, _metadata())
    finally:
        current_fs_scope.reset(tokens[1])
        current_thread_id.reset(tokens[0])
    body = host.body(tool.commit_route)
    approval_id = f"{PARENT}:{tool.name}:{CALL}"
    assert body["approval"] == {"approval_id": approval_id, "decision": "once"}
    assert body["thread_id"] == PARENT
    assert body["turn_id"] == TURN
    assert body[GATE_THREAD_ID_FIELD] == "wt-scope"
    # approval_id、登记、commit 三处同一个 thread（父对话优先）。
    assert host.body(tool.approval_route)["thread_id"] == PARENT


def test_turn_falls_back_to_stream_id_and_is_omitted_when_absent(tool: _Tool) -> None:
    host = _host_for(tool)
    tool.preview(PARENT)
    tool.commit(PARENT, {"tool_call_id": CALL, "current_stream_id": "stream-3"})
    assert host.body(tool.commit_route)["turn_id"] == "stream-3"
    host.calls.clear()
    tool.module.preview_cache.clear()
    tool.preview(PARENT)
    tool.commit(PARENT, {"tool_call_id": CALL})
    assert "turn_id" not in host.body(tool.commit_route)
    assert GATE_THREAD_ID_FIELD not in host.body(tool.commit_route)


def test_thread_id_prefers_parent_thread() -> None:
    assert ticket.install_thread_id({"parent_thread_id": PARENT, "thread_id": SUBAGENT_THREAD}, {}) == PARENT
    assert ticket.install_thread_id({"thread_id": SUBAGENT_THREAD}, {}) == SUBAGENT_THREAD
    assert ticket.install_thread_id({}, {"configurable": {"thread_id": "cfg"}}) == "cfg"


@pytest.mark.parametrize("failure", ["forbidden", "unreachable", "unregistered"])
def test_registration_failure_never_shows_the_card(tool: _Tool, failure: str) -> None:
    code = CLI_TICKET_CODE.replace("REPLAYED", "PREVIEW_MISSING")
    code = code if tool.name == CLI_INSTALL_TOOL_NAME else code.replace("LOCAL_CLI", "LOCAL_MCP")
    reply: Any = {
        "forbidden": _forbidden(tool.approval_route, {"code": code, "message": "m", "retryable": False}),
        "unreachable": httpx.ConnectError("refused"),
        "unregistered": {"registered": False},
    }[failure]
    host = _host_for(tool, **{tool.approval_route: reply})
    tool.preview(PARENT)
    text, ask = tool.commit(PARENT, _metadata())
    ask.assert_not_awaited()
    assert tool.commit_route not in host.routes()
    assert text.startswith("Error: ")
    if failure == "forbidden":
        assert text.startswith(f"Error: {code}: ")
        assert NO_RETRY in text or "重新 preview" in text
        assert json.loads(text.splitlines()[1])["error"]["retryable"] is False


def test_commit_403_ticket_rejection_is_passed_through_once_without_retry(tool: _Tool) -> None:
    code = CLI_TICKET_CODE if tool.name == CLI_INSTALL_TOOL_NAME else MCP_TICKET_CODE
    body = {"code": code, "message": "rejected", "retryable": False, "reason": "safety_on"}
    host = _host_for(tool, **{tool.commit_route: _forbidden(tool.commit_route, body)})
    tool.preview(PARENT)
    text, _ = tool.commit(PARENT, _metadata())
    assert host.routes().count(tool.commit_route) == 1
    head, fields = text.splitlines()
    assert head.startswith(f"Error: {code}: ") and head.endswith("(retryable=false)")
    assert NO_RETRY in head
    assert json.loads(fields)["error"] == {
        "code": code,
        "retryable": False,
        "hint": rejection_hint(code),
        "reason": "safety_on",
    }


def test_external_session_denial_is_recognised_for_mcp() -> None:
    tool = _Tool(MCP_INSTALL_TOOL_NAME)
    try:
        reply = {"status": "error", "error_code": LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED, "message": "external"}
        host = _host_for(tool, **{tool.commit_route: reply})
        tool.preview(PARENT)
        text, _ = tool.commit(PARENT, _metadata())
    finally:
        tool.reset()
    assert host.routes().count(tool.commit_route) == 1
    assert text.startswith(f"Error: {LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED}: ")
    assert NO_RETRY in text and "自己的对话" in text
    assert json.loads(text.splitlines()[1])["error"]["retryable"] is False


def test_external_session_registration_denial_never_shows_the_card() -> None:
    """Q398：宿主在登记时就拒绝外部会话（403 专用码）——不弹卡、不 commit，回执不可重试。"""
    tool = _Tool(MCP_INSTALL_TOOL_NAME)
    body = {"code": LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED, "message": "external", "retryable": False}
    try:
        host = _host_for(tool, **{tool.approval_route: _forbidden(tool.approval_route, body)})
        tool.preview(PARENT)
        scope = current_fs_scope.set("wt-scope")
        try:
            text, ask = tool.commit(PARENT, _metadata())
        finally:
            current_fs_scope.reset(scope)
    finally:
        tool.reset()
    ask.assert_not_awaited()
    assert tool.commit_route not in host.routes()
    assert host.routes().count(tool.approval_route) == 1
    assert host.body(tool.approval_route)[GATE_THREAD_ID_FIELD] == "wt-scope"
    head, fields = text.splitlines()
    assert head.startswith(f"Error: {LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED}: ")
    assert head.endswith("(retryable=false)") and NO_RETRY in head
    assert json.loads(fields)["error"]["retryable"] is False


def test_exec_cap_denial_is_recognised_for_cli() -> None:
    tool = _Tool(CLI_INSTALL_TOOL_NAME)
    try:
        reply = {"status": "error", "error_code": ISSUE_EXEC_CAP_DENIED, "message": "capped"}
        host = _host_for(tool, **{tool.commit_route: reply})
        tool.preview(PARENT)
        text, _ = tool.commit(PARENT, _metadata())
    finally:
        tool.reset()
    assert host.routes().count(tool.commit_route) == 1
    assert text.startswith(f"Error: {ISSUE_EXEC_CAP_DENIED}: ")
    assert NO_RETRY in text


@pytest.mark.parametrize(
    ("data", "expected"),
    [
        ({"code": "LOCAL_CLI_INSTALL_APPROVAL_DENIED", "reason": "r"}, ("LOCAL_CLI_INSTALL_APPROVAL_DENIED", "r")),
        ({"error_code": LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED}, (LOCAL_MCP_INSTALL_EXTERNAL_SESSION_DENIED, None)),
        ({"error_code": "LOCAL_MCP_INSTALL_FIELD_FORBIDDEN"}, ("LOCAL_MCP_INSTALL_FIELD_FORBIDDEN", None)),
        ({"error_code": "LOCAL_MCP_INSTALL_DENIED"}, None),
        ({"error_code": "LOCAL_CLI_INSTALL_FAILED"}, None),
        ("x", None),
    ],
)
def test_host_rejection_only_matches_non_retryable_codes(data: Any, expected: Any) -> None:
    assert host_rejection(data) == expected
