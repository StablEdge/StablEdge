"""foot 的 `requested_capabilities`：点名能力的可用性、不可用原因、模式限制与 foot 书写。

插件只看本轮绑定、不进 explicit_skills；MCP / CLI 只在 Agent Lite / Complex 查宿主索引，
其余模式整组标为不可用且不请求宿主。
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from pydantic import ValidationError

from app.agent.prompts.definition import render_foot
from app.agent.prompts.definition_keys import FOOT_KEYS, FOOT_REQUESTED_CAPABILITIES, FOOT_REQUESTED_SKILLS
from app.agent.services import mcp_adapter
from app.api.agent import requested_capabilities as rc
from app.api.agent.capability_contracts import CAPABILITY_TARGET_MAX_CHARS
from app.api.agent.contracts import MessageRequest
from app.api.agent.definition_foot import user_turn_foot
from app.cli import gateway as cli_gateway_module
from app.cli.constants import ROUTE_CLI_INDEX
from app.cli.gateway import CliGateway
from app.mcp.constants import ROUTE_MCP_DESCRIBE, ROUTE_MCP_INDEX
from app.mcp.gateway import McpGateway

THREAD = "thread-cap"
_ACTIVATION = {
    "kind": "activation",
    "instance_id": "activation:demo.notes",
    "plugin_id": "demo.notes",
    "plugin_version": "1.0.0",
    "skill_name": "plugin.demo.notes",
}


class _Calls:
    def __init__(self) -> None:
        self.routes: list[str] = []


@pytest.fixture
def calls() -> Iterator[_Calls]:
    """注入假 MCP / CLI 宿主：github 服务器有一个工具，CLI 只有 gh。"""
    recorded = _Calls()

    async def mcp_post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        recorded.routes.append(route)
        if route == ROUTE_MCP_INDEX:
            return {"servers": [{"name": "github", "description": "GitHub"}], "catalog_version": 1}
        if route == ROUTE_MCP_DESCRIBE:
            known = {"mcp__github__list_issues"}
            return {"tools": [{"name": name} for name in payload["names"] if name in known]}
        raise AssertionError(route)

    async def cli_post(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        recorded.routes.append(route)
        assert route == ROUTE_CLI_INDEX
        return {"tools": [{"name": "gh", "summary": "GitHub CLI", "invocation": "gh"}]}

    mcp_adapter.set_gateway_for_tests(McpGateway(post=mcp_post))
    cli_gateway_module.set_gateway_for_tests(CliGateway(post=cli_post))
    yield recorded
    mcp_adapter.set_gateway_for_tests(None)
    cli_gateway_module.set_gateway_for_tests(None)


def _request(*refs: tuple[str, str], **extra: Any) -> MessageRequest:
    return MessageRequest(
        thread_id=THREAD,
        content="hi",
        model_key="test-model",
        explicit_capabilities=[{"kind": kind, "target": target} for kind, target in refs],
        **extra,
    )


def test_contract_rejects_unknown_kinds_extra_fields_and_bad_targets() -> None:
    with pytest.raises(ValidationError):
        _request(("skill", "pdf"))
    with pytest.raises(ValidationError):
        _request(("cli", ""))
    with pytest.raises(ValidationError):
        _request(("cli", "x" * (CAPABILITY_TARGET_MAX_CHARS + 1)))
    with pytest.raises(ValidationError):
        MessageRequest(
            thread_id=THREAD,
            content="hi",
            model_key="test-model",
            explicit_capabilities=[{"kind": "cli", "target": "gh", "title": "GitHub"}],
        )
    assert MessageRequest(thread_id=THREAD, content="hi", model_key="m").explicit_capabilities is None


def test_foot_key_is_whitelisted_right_after_requested_skills() -> None:
    assert FOOT_KEYS.index(FOOT_REQUESTED_CAPABILITIES) == FOOT_KEYS.index(FOOT_REQUESTED_SKILLS) + 1


@pytest.mark.asyncio
async def test_no_refs_writes_nothing_and_asks_no_host(calls: _Calls) -> None:
    assert await rc.requested_capabilities_value(_request()) == ""
    assert calls.routes == []


@pytest.mark.asyncio
async def test_available_capabilities_list_names_and_usage_only(calls: _Calls) -> None:
    req = _request(
        ("plugin", "demo.notes"),
        ("mcp_server", "github"),
        ("mcp_tool", "mcp__github__list_issues"),
        ("cli", "gh"),
        plugin_bindings=[_ACTIVATION],
    )
    value = await rc.requested_capabilities_value(req)
    lines = value.split("\n")
    assert lines[0].startswith("The user explicitly referenced")
    assert 'plugin "demo.notes": available' in lines[1]
    assert 'skill_name="plugin.demo.notes"' in lines[1]
    assert 'mcp_server "github": available' in lines[2] and '"server:github <keywords>"' in lines[2]
    assert '"select:mcp__github__list_issues"' in lines[3] and "call_deferred_tool" in lines[3]
    assert 'cli "gh": available' in lines[4] and 'as "gh"' in lines[4]
    assert "unavailable" not in value
    assert len(lines) == 5


@pytest.mark.asyncio
async def test_unavailable_items_carry_reasons_and_a_do_not_try_guide(calls: _Calls) -> None:
    req = _request(
        ("plugin", "demo.missing"),
        ("mcp_server", "jira"),
        ("mcp_tool", "mcp__github__delete_repo"),
        ("mcp_tool", "not-an-mcp-name"),
        ("cli", "ffmpeg"),
        plugin_bindings=[_ACTIVATION],
    )
    value = await rc.requested_capabilities_value(req)
    assert f'plugin "demo.missing": unavailable ({rc.REASON_PLUGIN_NOT_BOUND}' in value
    assert f'mcp_server "jira": unavailable ({rc.REASON_NOT_AVAILABLE}' in value
    assert f'mcp_tool "mcp__github__delete_repo": unavailable ({rc.REASON_NOT_AVAILABLE}' in value
    assert f'mcp_tool "not-an-mcp-name": unavailable ({rc.REASON_INVALID_NAME}' in value
    assert f'cli "ffmpeg": unavailable ({rc.REASON_NOT_AVAILABLE}' in value
    assert value.endswith(rc._UNAVAILABLE_GUIDE)
    # 名字不合法的工具不送去 describe。
    assert calls.routes.count(ROUTE_MCP_DESCRIBE) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "extra",
    [
        {"chat_mode": "chat"},
        {"chat_mode": "plan"},
        {"chat_mode": "agent", "focus": {"system_prompt": "盯着终端"}},
        {"chat_mode": "agent", "task_builder": True},
    ],
)
async def test_mode_blocks_mcp_and_cli_without_asking_the_host(calls: _Calls, extra: dict[str, Any]) -> None:
    req = _request(
        ("plugin", "demo.notes"),
        ("mcp_server", "github"),
        ("mcp_tool", "mcp__github__list_issues"),
        ("cli", "gh"),
        plugin_bindings=[_ACTIVATION],
        **extra,
    )
    value = await rc.requested_capabilities_value(req)
    assert 'plugin "demo.notes": available' in value
    for name in ('mcp_server "github"', 'mcp_tool "mcp__github__list_issues"', 'cli "gh"'):
        assert f"{name}: unavailable ({rc.REASON_MODE_BLOCKED}" in value
    assert calls.routes == []


@pytest.mark.asyncio
async def test_host_unreachable_is_reported_instead_of_guessing() -> None:
    async def down(route: str, payload: dict[str, Any], timeout: float) -> Any:  # noqa: ARG001
        raise ConnectionError("down")

    mcp_adapter.set_gateway_for_tests(McpGateway(post=down))
    cli_gateway_module.set_gateway_for_tests(CliGateway(post=down))
    try:
        value = await rc.requested_capabilities_value(_request(("mcp_server", "github"), ("cli", "gh")))
    finally:
        mcp_adapter.set_gateway_for_tests(None)
        cli_gateway_module.set_gateway_for_tests(None)
    assert f'mcp_server "github": unavailable ({rc.REASON_HOST_UNAVAILABLE}' in value
    assert f'cli "gh": unavailable ({rc.REASON_HOST_UNAVAILABLE}' in value


@pytest.mark.asyncio
async def test_refs_are_deduplicated_capped_and_names_are_quoted(calls: _Calls) -> None:
    refs = [("cli", "gh"), ("cli", "gh")] + [("cli", f"tool{i}") for i in range(rc.REQUESTED_CAPABILITIES_MAX + 4)]
    value = await rc.requested_capabilities_value(_request(*refs))
    item_lines = [line for line in value.split("\n") if line.startswith("- ")]
    assert len(item_lines) == rc.REQUESTED_CAPABILITIES_MAX
    assert sum('cli "gh"' in line for line in item_lines) == 1

    tricky = await rc.requested_capabilities_value(_request(("cli", 'a"\nb')))
    assert '"a\\"\\nb"' in tricky


@pytest.mark.asyncio
async def test_user_turn_foot_writes_the_key_and_keeps_plugins_out_of_requested_skills(calls: _Calls) -> None:
    req = _request(("plugin", "demo.notes"), plugin_bindings=[_ACTIVATION])
    foot = await user_turn_foot(req, ["pdf"], None, "")
    assert foot[FOOT_REQUESTED_SKILLS].count("pdf") == 1
    assert "demo.notes" not in foot[FOOT_REQUESTED_SKILLS]
    assert "demo.notes" in foot[FOOT_REQUESTED_CAPABILITIES]
    rendered = render_foot(foot)
    assert rendered.index("requested_skills:") < rendered.index("requested_capabilities:")

    empty = await user_turn_foot(_request(), [], None, "")
    assert FOOT_REQUESTED_CAPABILITIES not in render_foot(empty)
