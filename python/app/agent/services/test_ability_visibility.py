"""CLI 与 MCP 按会话模式的可见性：只有 Agent Lite / Complex 可见；Chat、Plan、专注隐藏，
Task Builder、办公室团队维持隐藏；宿主不可用时都隐藏。两者共用 ``agent_tools_hidden_for_mode``。"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from typing import Any

import pytest

from app.agent.services import mcp_adapter
from app.agent.services.ability_visibility import (
    CHAT_MODE_METADATA_KEY,
    FOCUS_HEAD_CTX_KEY,
    TASK_BUILDER_METADATA_KEY,
    TEAM_METADATA_KEY,
    agent_tools_hidden_for_mode,
)
from app.agent.services.focus_risk import FOCUS_MODE_METADATA_KEY
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT, MODE_PLAN
from app.cli import gateway as cli_gateway_module
from app.cli.gateway import CliGateway
from app.cli.visibility import cli_visible
from app.mcp.gateway import McpGateway

_UNAVAILABLE_URL = "http://127.0.0.1:0"


async def _post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
    return {}


def _agent(**extra: Any) -> dict[str, Any]:
    return {CHAT_MODE_METADATA_KEY: MODE_AGENT, **extra}


#: (用例名, 元数据, 期望可见)。
_CASES: list[tuple[str, dict[str, Any], bool]] = [
    ("agent", _agent(), True),
    ("agent_complex", _agent(harness=True), True),
    ("missing_mode_is_agent", {}, True),
    ("chat", {CHAT_MODE_METADATA_KEY: MODE_CHAT}, False),
    ("plan", {CHAT_MODE_METADATA_KEY: MODE_PLAN}, False),
    ("focus_tool_metadata", _agent(**{FOCUS_MODE_METADATA_KEY: True}), False),
    ("focus_head_ctx", _agent(**{FOCUS_HEAD_CTX_KEY: object()}), False),
    ("not_focus_flags", _agent(**{FOCUS_MODE_METADATA_KEY: False, FOCUS_HEAD_CTX_KEY: None}), True),
    ("task_builder", _agent(**{TASK_BUILDER_METADATA_KEY: True}), False),
    ("team", _agent(**{TEAM_METADATA_KEY: {"x": 1}}), False),
]
_IDS = [case[0] for case in _CASES]
_PARAMS = [case[1:] for case in _CASES]


@pytest.fixture
def hosts_available() -> Iterator[None]:
    cli_gateway_module.set_gateway_for_tests(CliGateway(post=_post))
    mcp_adapter.set_gateway_for_tests(McpGateway(post=_post))
    yield
    cli_gateway_module.set_gateway_for_tests(None)
    mcp_adapter.set_gateway_for_tests(None)


@pytest.fixture
def hosts_unavailable() -> Iterator[None]:
    cli_gateway_module.set_gateway_for_tests(CliGateway(_UNAVAILABLE_URL))
    mcp_adapter.set_gateway_for_tests(McpGateway(_UNAVAILABLE_URL))
    yield
    cli_gateway_module.set_gateway_for_tests(None)
    mcp_adapter.set_gateway_for_tests(None)


@pytest.mark.usefixtures("hosts_available")
@pytest.mark.parametrize(("metadata", "visible"), _PARAMS, ids=_IDS)
def test_cli_visible_by_mode(metadata: Mapping[str, Any], visible: bool) -> None:
    assert cli_visible(metadata) is visible


@pytest.mark.usefixtures("hosts_available")
@pytest.mark.parametrize(("metadata", "visible"), _PARAMS, ids=_IDS)
def test_mcp_visible_by_mode(metadata: Mapping[str, Any], visible: bool) -> None:
    assert mcp_adapter.mcp_visible(metadata) is visible


@pytest.mark.parametrize(("metadata", "visible"), _PARAMS, ids=_IDS)
def test_shared_mode_judgement(metadata: Mapping[str, Any], visible: bool) -> None:
    assert agent_tools_hidden_for_mode(metadata) is not visible


@pytest.mark.usefixtures("hosts_unavailable")
@pytest.mark.parametrize("check", [cli_visible, mcp_adapter.mcp_visible], ids=["cli", "mcp"])
def test_hidden_when_host_unavailable(check: Callable[[Mapping[str, Any]], bool]) -> None:
    assert check(_agent()) is False
