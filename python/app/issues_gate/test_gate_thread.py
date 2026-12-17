"""对外发消息守门（Q136-C9 P2）：浏览器写动作与 MCP 调用带 ``gate_thread_id``，取值与 shell 一致。
Q315 起读动作也带（执行封顶用），宿主读动作不过写闸门。

只读子代理：浏览器隔离键是 ``subagent-…``，``gate_thread_id`` 回落父对话；operator 子代理：
工作树作用域 ``worktree-…`` 就是 ``gate_thread_id``。两种都断言等于 ``fs_scope_thread_id()``。
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from app.agent.services import mcp_adapter
from app.issues_gate.gate_thread import GATE_THREAD_ID_FIELD
from app.mcp.constants import ROUTE_MCP_CALL
from app.mcp.gateway import McpGateway
from app.runtime.context import (
    browser_scope,
    browser_scope_override,
    current_thread_id,
    fs_scope_override,
    fs_scope_thread_id,
)
from app.security_proxy import RustSecurityProxy
from app.security_proxy.routes import (
    _ROUTE_BROWSER_TOOL_SCREENSHOT,
    _ROUTE_BROWSER_TOOL_TABS,
    _ROUTE_BROWSER_TOOL_TEXT,
)
from app.tools import browser_tool

PARENT = "thread-parent"
READONLY_SUBAGENT = "subagent-worker-1"
OPERATOR_SCOPE = "worktree-abc123"
MCP_NAME = "mcp__fs__write_file"
_MCP_OK = {"status": "ok", "content": [], "structured": None, "is_error": False, "truncated": False}
_BROWSER_OK = {"message": "ok", "status": "filled", "verified": True, "username": "u"}
HOST_BROWSER_ROUTES = (
    Path(__file__).resolve().parents[3] / "src-tauri" / "src" / "security" / "server" / "routes" / "browser_tool.rs"
)


@contextmanager
def _readonly_subagent() -> Iterator[None]:
    token = current_thread_id.set(PARENT)
    try:
        with browser_scope_override(READONLY_SUBAGENT):
            yield
    finally:
        current_thread_id.reset(token)


@contextmanager
def _operator_subagent() -> Iterator[None]:
    token = current_thread_id.set(PARENT)
    try:
        with browser_scope_override(OPERATOR_SCOPE), fs_scope_override(OPERATOR_SCOPE):
            yield
    finally:
        current_thread_id.reset(token)


SCENES = [(_readonly_subagent, PARENT), (_operator_subagent, OPERATOR_SCOPE)]


async def _browser_writes() -> list[dict[str, Any]]:
    """经 ``RustSecurityProxy`` 发五个写动作，返回宿主收到的请求体。"""
    sent: list[dict[str, Any]] = []

    async def _capture(self: Any, route: str, payload: dict[str, Any], timeout: float) -> dict[str, Any]:  # noqa: ARG001
        sent.append(payload)
        return dict(_BROWSER_OK)

    proxy = RustSecurityProxy("http://127.0.0.1:12345")
    tid = browser_scope()
    with patch.object(RustSecurityProxy, "_browser_tool_call", _capture):
        await proxy.browser_tool_click(thread_id=tid, selector="#a")
        await proxy.browser_tool_type(thread_id=tid, selector="#a", text="x")
        await proxy.browser_tool_execute_js(thread_id=tid, script="1")
        await proxy.browser_tool_login(thread_id=tid, domain="example.com", submit=True)
        await proxy.browser_tool_fill_generated_password(
            thread_id=tid, domain="example.com", username="u", password_selector="#p", confirm_selector=None
        )
    return sent


@pytest.mark.asyncio
@pytest.mark.parametrize(("scene", "expected"), SCENES)
async def test_browser_writes_carry_shell_scope(scene: Any, expected: str) -> None:
    with scene():
        assert fs_scope_thread_id() == expected
        # 浏览器隔离键是子代理自己的，不是父对话。
        assert browser_tool._tid() != PARENT
        sent = await _browser_writes()
    assert len(sent) == 5
    for payload in sent:
        assert payload[GATE_THREAD_ID_FIELD] == expected
        assert payload["thread_id"] in {READONLY_SUBAGENT, OPERATOR_SCOPE}


@pytest.mark.asyncio
@pytest.mark.parametrize(("scene", "expected"), SCENES)
async def test_browser_read_actions_carry_gate_thread_for_exec_cap(scene: Any, expected: str) -> None:
    """Q315 新契约：读动作也带 ``gate_thread_id``（宿主执行封顶按它判外部会话），取值同写动作。

    Q136-C9 当初要求读动作不带，是怕只读子代理的读动作被写闸门误拒。宿主读动作 handler 只过执行封顶
    （``exec_guard``）、不过写闸门（``write_guard``），带上无害；宿主侧证明见
    ``src-tauri/src/issues/tests/browser_read_gate_tests.rs``（只读子代理读动作放行、外部会话被封顶拒）。
    """
    sent: list[tuple[str, dict[str, Any]]] = []

    async def _capture(self: Any, route: str, payload: dict[str, Any], timeout: float) -> dict[str, Any]:  # noqa: ARG001
        sent.append((route, payload))
        return {}

    proxy = RustSecurityProxy("http://127.0.0.1:12345")
    with scene(), patch.object(RustSecurityProxy, "_browser_tool_call", _capture):
        tid = browser_scope()
        await proxy.browser_tool_get_text(thread_id=tid, selector="body")
        await proxy.browser_tool_screenshot(thread_id=tid)
        await proxy.browser_tool_tabs(thread_id=tid)
    assert [route for route, _ in sent] == [
        _ROUTE_BROWSER_TOOL_TEXT,
        _ROUTE_BROWSER_TOOL_SCREENSHOT,
        _ROUTE_BROWSER_TOOL_TABS,
    ]
    for _, payload in sent:
        assert payload[GATE_THREAD_ID_FIELD] == expected
        # 浏览器隔离键仍是子代理自己的，gate_thread_id 只用来判约束。
        assert payload["thread_id"] in {READONLY_SUBAGENT, OPERATOR_SCOPE}
        assert payload["thread_id"] != PARENT


def test_host_read_handlers_skip_the_write_gate() -> None:
    """宿主读动作 handler 只过执行封顶、不过写闸门：读动作带 ``gate_thread_id`` 不会被写闸门拒（Q136-C9 原意）。"""
    source = HOST_BROWSER_ROUTES.read_text(encoding="utf-8")
    for handler in ("browser_tool_get_text", "browser_tool_screenshot", "browser_tool_tabs"):
        start = source.index(f"fn {handler}(")
        body = source[start : source.index("\n}\n", start)]
        assert "exec_guard(" in body, handler
        assert "write_guard(" not in body, handler


@pytest.mark.asyncio
@pytest.mark.parametrize(("scene", "expected"), SCENES)
async def test_mcp_call_carries_shell_scope(scene: Any, expected: str) -> None:
    sent: list[dict[str, Any]] = []

    async def _post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        if route == ROUTE_MCP_CALL:
            sent.append(payload)
        return dict(_MCP_OK)

    async def _quiet(name: str, payload: dict[str, Any], config: Any) -> None:  # noqa: ARG001
        return None

    mcp_adapter.set_gateway_for_tests(McpGateway(post=_post))
    try:
        with scene(), patch.object(mcp_adapter, "emit_custom_event", _quiet):
            metadata = {"thread_id": READONLY_SUBAGENT, "tool_call_id": "c1"}
            await mcp_adapter.call_mcp(MCP_NAME, {}, metadata, None)
            assert fs_scope_thread_id() == expected
    finally:
        mcp_adapter.set_gateway_for_tests(None)
    [payload] = sent
    assert payload[GATE_THREAD_ID_FIELD] == expected
    assert payload["thread_id"] == READONLY_SUBAGENT
