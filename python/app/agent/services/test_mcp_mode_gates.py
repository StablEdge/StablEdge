"""MCP 各入口按会话模式统一：只有 Agent Lite / Complex 可见可调；Chat、Plan、专注都隐藏 / 拒绝。

入口：head 的 mcp 键（轮初）、工具结果后的 reminder（轮内）、非周期管线 system 段、凭名字调 ``mcp__…`` 的执行守门。
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from typing import Any
from unittest.mock import patch

import pytest
from pydantic import BaseModel

from app.agent.nodes import tool_node as tool_node_module
from app.agent.nodes.definition_reminder import apply_definition_reminder
from app.agent.nodes.tool_node import make_tool_node
from app.agent.prompts.definition import SEEN_STATE_KEY
from app.agent.prompts.definition_keys import HEAD_MCP
from app.agent.prompts.definition_providers import TURN_START, compute_values
from app.agent.prompts.mcp_head import MCP_HEAD_PROVIDER, mcp_system_section
from app.agent.services import mcp_adapter
from app.agent.services.ability_visibility import (
    CHAT_MODE_METADATA_KEY,
    FOCUS_HEAD_CTX_KEY,
    FOCUS_STATE_KEY,
    LOCAL_ABILITY_MODE_BLOCKED,
)
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT, MODE_PLAN
from app.mcp.constants import ROUTE_MCP_CALL, ROUTE_MCP_INDEX
from app.mcp.gateway import McpGateway
from app.primitives.messages import AIMessage, ToolMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.tools.deferred_tool_constants import CALL_DEFERRED_TOOL_NAME
from app.tools.deferred_tools import make_deferred_meta_tools

MCP_NAME = "mcp__fs__read_file"
_INDEX = {"servers": [{"name": "fs", "description": "文件"}], "generation": 1}
_OK = {"status": "ok", "content": [{"type": "text", "text": "file body"}], "is_error": False, "truncated": False}

#: (用例名, graph state / head 上下文里的模式字段, 期望可见)。专注在 state 里是 focus_system_prompt，在 head 上下文里是 focus。
_STATE_CASES = [
    ("agent", {CHAT_MODE_METADATA_KEY: MODE_AGENT, FOCUS_STATE_KEY: None}, True),
    ("chat", {CHAT_MODE_METADATA_KEY: MODE_CHAT, FOCUS_STATE_KEY: None}, False),
    ("plan", {CHAT_MODE_METADATA_KEY: MODE_PLAN, FOCUS_STATE_KEY: None}, False),
    ("focus", {CHAT_MODE_METADATA_KEY: MODE_AGENT, FOCUS_STATE_KEY: "盯着终端"}, False),
]
_HEAD_CASES = [
    ("agent", {CHAT_MODE_METADATA_KEY: MODE_AGENT, FOCUS_HEAD_CTX_KEY: None}, True),
    ("chat", {CHAT_MODE_METADATA_KEY: MODE_CHAT, FOCUS_HEAD_CTX_KEY: None}, False),
    ("plan", {CHAT_MODE_METADATA_KEY: MODE_PLAN, FOCUS_HEAD_CTX_KEY: None}, False),
    ("focus", {CHAT_MODE_METADATA_KEY: MODE_AGENT, FOCUS_HEAD_CTX_KEY: object()}, False),
]


def _params(cases: list[tuple[str, dict[str, Any], bool]]) -> Any:
    return pytest.mark.parametrize(("fields", "visible"), [case[1:] for case in cases], ids=[c[0] for c in cases])


class _Host:
    def __init__(self) -> None:
        self.calls: list[str] = []

    async def __call__(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        self.calls.append(route)
        return {ROUTE_MCP_INDEX: _INDEX, ROUTE_MCP_CALL: _OK}[route]


@pytest.fixture
def host() -> Iterator[_Host]:
    fake = _Host()
    mcp_adapter.set_gateway_for_tests(McpGateway(post=fake))
    token = current_thread_id.set("t1")
    yield fake
    current_thread_id.reset(token)
    mcp_adapter.set_gateway_for_tests(None)


@_params(_HEAD_CASES)
def test_turn_start_head_key(host: _Host, fields: dict[str, Any], visible: bool) -> None:  # noqa: ARG001
    values = asyncio.run(compute_values((MCP_HEAD_PROVIDER,), TURN_START, fields))
    assert (HEAD_MCP in values) is visible


@_params(_STATE_CASES)
def test_tool_result_reminder(host: _Host, fields: dict[str, Any], visible: bool) -> None:  # noqa: ARG001
    state = {SEEN_STATE_KEY: {}, **fields}
    update: dict[str, Any] = {"messages": [ToolMessage(content="x", tool_call_id="c1")]}
    executed = [(None, {"tool_call_id": "c1", "tool_name": "pdf_read"})]
    reminded = asyncio.run(apply_definition_reminder(state, update, executed, None, {}))
    assert (reminded == "c1") is visible
    assert (HEAD_MCP in str(update["messages"][0].content)) is visible


@_params(_STATE_CASES)
def test_non_cycle_system_section(host: _Host, fields: dict[str, Any], visible: bool) -> None:  # noqa: ARG001
    section = asyncio.run(mcp_system_section(fields, [CALL_DEFERRED_TOOL_NAME]))
    assert bool(section) is visible


class _Args(BaseModel):
    path: str


async def _run_node(state: dict[str, Any]) -> dict[str, Any]:
    async def _read(path: str) -> str:
        return path

    base = [StructuredTool.from_function(coroutine=_read, name="pdf_read", description="读取", args_schema=_Args)]
    node = make_tool_node(base + make_deferred_meta_tools(base))
    call = {"id": "c1", "name": CALL_DEFERRED_TOOL_NAME, "args": {"name": MCP_NAME, "arguments": {}}}

    async def _swallow(*_args: Any, **_kwargs: Any) -> None:
        """节点外没有 LangGraph 父 run，自定义事件无处可投。"""

    full_state = {"messages": [AIMessage(content="", tool_calls=[call])], "tool_results": [], **state}
    with (
        patch.object(tool_node_module, "dispatch", _swallow),
        patch.object(mcp_adapter, "emit_custom_event", _swallow),
    ):
        return await node(full_state, {"metadata": {"thread_id": "t1"}})  # type: ignore[arg-type]


@_params(_STATE_CASES)
def test_calling_mcp_by_name_is_gated_by_mode(host: _Host, fields: dict[str, Any], visible: bool) -> None:
    [result] = asyncio.run(_run_node(fields))["tool_results"]
    assert (ROUTE_MCP_CALL in host.calls) is visible
    assert ("file body" in result["output"]) is visible
    # Chat 先被 mode_policy 的执行守门拦下（原有行为）；Plan、专注由 call_mcp 的模式守门拒绝。
    if not visible and fields[CHAT_MODE_METADATA_KEY] != MODE_CHAT:
        assert result["output"].startswith(f"Error: {LOCAL_ABILITY_MODE_BLOCKED}:")
        assert MCP_NAME in result["output"]
    assert result["output"].startswith("Error") is not visible
