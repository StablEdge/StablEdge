"""cli_install / mcp_install 的专注守门：专注模式不请求宿主、不弹审批卡，回 ``LOCAL_ABILITY_MODE_BLOCKED``；
Agent 模式照常 preview（请求宿主）、登记审批票据（Q359）再 commit（弹审批卡后请求宿主）。"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable, Iterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.services.ability_visibility import (
    FOCUS_CLI_INSTALL_MESSAGE,
    FOCUS_MCP_INSTALL_MESSAGE,
    LOCAL_ABILITY_MODE_BLOCKED,
)
from app.agent.services.focus_risk import FOCUS_MODE_METADATA_KEY
from app.agent.services.mode_policy import MODE_AGENT
from app.agent.services.tool_permissions import ApprovalOutcome
from app.cli import install_gateway as cli_install_gateway
from app.cli.install_constants import ROUTE_CLI_INSTALL_APPROVAL, ROUTE_CLI_INSTALL_COMMIT, ROUTE_CLI_INSTALL_PREVIEW
from app.mcp import install_gateway as mcp_install_gateway
from app.mcp.install_constants import ROUTE_MCP_INSTALL_APPROVAL, ROUTE_MCP_INSTALL_COMMIT, ROUTE_MCP_INSTALL_PREVIEW
from app.tools import cli_install, mcp_install

TOKEN = "tok-1"
_PREVIEW_OK = {"status": "ok", "preview_token": TOKEN}
_CLI_PREVIEW = {**_PREVIEW_OK, "command": "npm.cmd", "args": ["install", "-g", "typescript"], "source": "npm"}
_MCP_PREVIEW = {**_PREVIEW_OK, "servers": [{"name": "fs", "command": "npx", "args": ["-y", "pkg"]}]}
_REGISTERED = {"registered": True}
_APPROVAL_ROUTES = (ROUTE_CLI_INSTALL_APPROVAL, ROUTE_MCP_INSTALL_APPROVAL)


class _Host:
    def __init__(self, responses: dict[str, Any]) -> None:
        self.responses = responses
        self.routes: list[str] = []

    async def post(self, route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG002
        self.routes.append(route)
        return self.responses[route]


#: (用例名, 工具模块, 网关模块与网关类名, preview 参数, preview 路由, commit 路由, 专注文案)。
_TOOLS = [
    (
        "cli_install",
        cli_install,
        (cli_install_gateway, "CliInstallGateway"),
        {"name": "tsc", "source": "npm", "package": "typescript"},
        (ROUTE_CLI_INSTALL_PREVIEW, _CLI_PREVIEW),
        (ROUTE_CLI_INSTALL_COMMIT, {"status": "ok", "installed": True}),
        FOCUS_CLI_INSTALL_MESSAGE,
    ),
    (
        "mcp_install",
        mcp_install,
        (mcp_install_gateway, "McpInstallGateway"),
        {"mcp_servers": {"fs": {"command": "npx", "args": ["-y", "pkg"]}}},
        (ROUTE_MCP_INSTALL_PREVIEW, _MCP_PREVIEW),
        (ROUTE_MCP_INSTALL_COMMIT, {"status": "ok", "written": ["fs"], "enabled": False}),
        FOCUS_MCP_INSTALL_MESSAGE,
    ),
]
_PARAMS = pytest.mark.parametrize(
    ("module", "gateway", "preview_args", "preview", "commit", "focus_message"),
    [case[1:] for case in _TOOLS],
    ids=[case[0] for case in _TOOLS],
)


@pytest.fixture
def host_for() -> Iterator[Callable[[Any, dict[str, Any]], _Host]]:
    installed: list[Any] = []

    def _install(gateway: Any, responses: dict[str, Any]) -> _Host:
        module, class_name = gateway
        host = _Host(responses)
        module.set_install_gateway_for_tests(getattr(module, class_name)(post=host.post))
        installed.append(module)
        return host

    yield _install
    for module in installed:
        module.set_install_gateway_for_tests(None)
    cli_install.preview_cache.clear()
    mcp_install.preview_cache.clear()


def _invoke(module: Any, metadata: dict[str, Any], args: dict[str, Any]) -> str:
    tool = cli_install.ALL_CLI_INSTALL_TOOLS[0] if module is cli_install else mcp_install.ALL_MCP_INSTALL_TOOLS[0]
    return asyncio.run(tool.ainvoke({"action_name": "装", **args}, config={"metadata": metadata}))


@_PARAMS
def test_focus_mode_is_blocked_without_host_or_card(
    host_for: Any, module: Any, gateway: Any, preview_args: Any, preview: Any, commit: Any, focus_message: str
) -> None:
    host = host_for(gateway, dict([preview, commit]))
    ask = AsyncMock(return_value=ApprovalOutcome.APPROVED)
    metadata = {"thread_id": "t1", "chat_mode": MODE_AGENT, FOCUS_MODE_METADATA_KEY: True}
    with patch.object(module, "ask_install_approval", ask):
        for args in ({"action": "preview", **preview_args}, {"action": "commit", "preview_token": TOKEN}):
            assert _invoke(module, metadata, args) == f"Error: {LOCAL_ABILITY_MODE_BLOCKED}: {focus_message}"
    assert host.routes == []
    ask.assert_not_awaited()


@_PARAMS
def test_agent_mode_keeps_the_original_flow(
    host_for: Any, module: Any, gateway: Any, preview_args: Any, preview: Any, commit: Any, focus_message: str
) -> None:
    host = host_for(gateway, {**dict([preview, commit]), **dict.fromkeys(_APPROVAL_ROUTES, _REGISTERED)})
    ask = AsyncMock(return_value=ApprovalOutcome.APPROVED)
    metadata = {"thread_id": "t1", "chat_mode": MODE_AGENT, FOCUS_MODE_METADATA_KEY: False}
    with patch.object(module, "ask_install_approval", ask):
        previewed = json.loads(_invoke(module, metadata, {"action": "preview", **preview_args}))
        assert previewed["preview_token"] == TOKEN
        committed = _invoke(module, metadata, {"action": "commit", "preview_token": TOKEN})
    assert not committed.startswith("Error"), committed
    assert focus_message not in committed
    approval = ROUTE_CLI_INSTALL_APPROVAL if module is cli_install else ROUTE_MCP_INSTALL_APPROVAL
    assert host.routes == [preview[0], approval, commit[0]]
    ask.assert_awaited_once()
