"""对话定时的共享规则兜底（开关打开时）：无人值守轮与子代理都登记不了定时。

- 无人值守轮：`schedule_create` 本体与确认门都回 `SCHEDULE_UNATTENDED_FORBIDDEN`，不调宿主。
- 子代理（quick / researcher / analyst / operator / builder）：工具面都从 `_get_base_tools()` 收窄，
  定时工具只挂在主图上，所以子代理根本拿不到 `schedule_*`——这里断言它不在任何子代理的工具集里。
- Chat 模式（0.4.5 不提供定时）：按模式过滤后没有 `schedule_*`；Agent Lite / Complex 都是 agent 模式，三件都在。
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any
from unittest.mock import MagicMock

import pytest

from app.agent.nodes.tool_confirm_schedule import confirm_schedule_create
from app.agent.services.mode_policy import MODE_AGENT, MODE_CHAT, filter_tools_by_mode
from app.agent.services.unattended_policy import META_UNATTENDED, current_unattended
from app.config import config as app_config
from app.primitives.tools import BaseTool, tool
from app.runtime.context import current_thread_id
from app.tools import schedule_constants, schedule_gateway
from app.tools.schedule_args import parse_create_args
from app.tools.schedule_card import confirmation
from app.tools.schedule_constants import (
    PROFILE_READ_ONLY,
    SCHEDULE_CONFIRMATION_METADATA_KEY,
    SCHEDULE_CREATE_TOOL_NAME,
    SCHEDULE_TOOL_NAMES,
    SCHEDULE_UNATTENDED_FORBIDDEN,
    TARGET_ORIGIN_THREAD,
)
from app.tools.schedule_tool import registered_schedule_tools

THREAD_ID = "thread-schedule-shared-rules"
CREATE_INPUT: dict[str, Any] = {"title": "日报", "prompt": "汇总今天的进展", "when": {"daily": "09:00"}}
TOOL_CALL_ID = "c1"


class RecordingProxy:
    """任何宿主调用都记下来；这些用例里一次都不该发生。"""

    def __init__(self) -> None:
        self.calls: list[str] = []

    def __getattr__(self, method: str) -> Any:
        async def _call(payload: dict[str, Any]) -> dict[str, Any]:
            self.calls.append(method)
            return {"ok": True}

        return _call


@pytest.fixture(autouse=True)
def _switch_on(monkeypatch: pytest.MonkeyPatch, tmp_path: Any) -> Iterator[RecordingProxy]:
    monkeypatch.setattr(schedule_constants, "SCHEDULE_TOOLS_ENABLED", True)
    monkeypatch.setattr(app_config, "user_root", str(tmp_path))
    proxy = RecordingProxy()
    monkeypatch.setattr(schedule_gateway, "_proxy", lambda: proxy)
    token = current_thread_id.set(THREAD_ID)
    yield proxy
    current_thread_id.reset(token)


def _registered_create() -> BaseTool:
    tools = {item.name: item for item in registered_schedule_tools()}
    assert SCHEDULE_TOOL_NAMES <= set(tools)
    return tools[SCHEDULE_CREATE_TOOL_NAME]


def _approved_unattended_metadata() -> dict[str, Any]:
    approval_id = f"{THREAD_ID}:{SCHEDULE_CREATE_TOOL_NAME}:{TOOL_CALL_ID}"
    proof = confirmation(approval_id, parse_create_args(CREATE_INPUT), TARGET_ORIGIN_THREAD, PROFILE_READ_ONLY)
    return {"thread_id": THREAD_ID, SCHEDULE_CONFIRMATION_METADATA_KEY: proof, META_UNATTENDED: True}


@pytest.mark.asyncio
async def test_unattended_turn_create_is_forbidden_even_with_card_proof(_switch_on: RecordingProxy) -> None:
    create = _registered_create()
    output = await create.ainvoke(CREATE_INPUT, config={"metadata": _approved_unattended_metadata()})
    assert json.loads(output)["error"]["code"] == SCHEDULE_UNATTENDED_FORBIDDEN
    token = current_unattended.set(True)
    try:
        output = await create.ainvoke(CREATE_INPUT, config={"metadata": {}})
    finally:
        current_unattended.reset(token)
    assert json.loads(output)["error"]["code"] == SCHEDULE_UNATTENDED_FORBIDDEN
    assert _switch_on.calls == []


@pytest.mark.asyncio
async def test_unattended_turn_confirm_gate_blocks_before_preview(_switch_on: RecordingProxy) -> None:
    metadata = {META_UNATTENDED: True}
    result = await confirm_schedule_create(CREATE_INPUT, THREAD_ID, TOOL_CALL_ID, metadata, {"metadata": metadata})
    assert result.blocked_message is not None
    assert json.loads(result.blocked_message)["error"]["code"] == SCHEDULE_UNATTENDED_FORBIDDEN
    assert _switch_on.calls == []


def test_chat_mode_has_no_schedule_tools() -> None:
    tools = registered_schedule_tools()
    assert filter_tools_by_mode(tools, MODE_CHAT) == []
    assert {item.name for item in filter_tools_by_mode(tools, MODE_AGENT)} == SCHEDULE_TOOL_NAMES
    assert {item.name for item in filter_tools_by_mode(tools, MODE_AGENT, harness=True)} == SCHEDULE_TOOL_NAMES


def test_subagents_never_get_schedule_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.api.agent import deps

    captured: dict[str, Any] = {}

    @tool("subagent")
    def fake_subagent_tool() -> str:
        """Stand-in for the subagent tool."""
        return ""

    def record_subagent_tool(engine: Any, registry: Any, base_tools: list[BaseTool], skills: Any) -> BaseTool:
        captured["registry"], captured["base_tools"] = registry, base_tools
        return fake_subagent_tool

    def record_team_tools(engine: Any, base_tools: list[BaseTool], skills: Any) -> list[BaseTool]:
        captured["team_base_tools"] = base_tools
        return []

    monkeypatch.setattr(deps, "_compiled_graph", None)
    monkeypatch.setattr(deps, "_registered_tools", [])
    monkeypatch.setattr(deps, "_get_engine", MagicMock)
    monkeypatch.setattr(deps, "build_agent_graph", lambda engine, tools, skill_registry=None: object())
    monkeypatch.setattr(deps, "create_subagent_tool", record_subagent_tool)
    monkeypatch.setattr(deps, "create_team_tools", record_team_tools)

    assert SCHEDULE_TOOL_NAMES <= {item.name for item in deps.registered_tools()}
    specs = captured["registry"].list_all()
    assert specs
    for spec in specs:
        # 与 delegate.py 同一回落：spec.tools 为 None 时子代理用 base_tools。
        surface = spec.tools if spec.tools is not None else captured["base_tools"]
        assert not SCHEDULE_TOOL_NAMES & {item.name for item in surface}, spec.name
    assert not SCHEDULE_TOOL_NAMES & {item.name for item in captured["base_tools"]}
    assert not SCHEDULE_TOOL_NAMES & {item.name for item in captured["team_base_tools"]}
