"""agent 节点按宿主能力隐藏工具：bind 时就隐藏；周期内按周期起点冻结，能力变化不改 system 与工具指纹。"""

from __future__ import annotations

from typing import Any

import pytest

from app.agent.nodes import agent_node_request
from app.agent.nodes.agent_node import make_agent_node
from app.agent.prompts import PromptBuilder
from app.agent.services.host_capability_policy import (
    AVAILABLE,
    BROWSER_USER_SESSION,
    CAPABILITY_FIELDS,
    HOST_CAPABILITIES_KEY,
    SCREEN_CAPTURE,
)
from app.primitives.messages import AIMessage, HumanMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools.browser_session_free import BrowserNoUserSessionTool
from app.tools.browser_tool import BrowserTool, browser
from app.tools.deferred_tools import _visible_tools, make_deferred_meta_tools
from app.tools.screenshot_tool import take_screenshot

_ALL = {name: AVAILABLE for name in CAPABILITY_FIELDS}
_DEGRADED = {**_ALL, SCREEN_CAPTURE: "no_display", BROWSER_USER_SESSION: "unavailable"}
_FINGERPRINTS = ("system_fingerprint", "tools_fingerprint", "structure_fingerprint")


class _Bound:
    def __init__(self, systems: list[str]) -> None:
        self._systems = systems

    def bind(self, **_kwargs):
        return self

    async def ainvoke(self, messages):
        self._systems.append(str(messages[0].content))
        return AIMessage(content="ok")


class _Engine:
    def __init__(self) -> None:
        self.systems: list[str] = []
        self.bound: list[list[Any]] = []

    async def get_model(self, _model_id):
        engine = self

        class _LLM:
            def bind_tools(self, tools):
                engine.bound.append(list(tools))
                return _Bound(engine.systems)

        return _LLM()

    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


def _fake_tool(name: str) -> StructuredTool:
    async def _run(path: str) -> str:
        return path

    return StructuredTool.from_function(coroutine=_run, name=name, description=f"{name} 工具")


def _state(capabilities: dict[str, str] | None) -> dict[str, Any]:
    return {
        "messages": [HumanMessage(content="你好")],
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "iteration": 0,
        "chat_mode": "agent",
        "mode_signature": "agent:lite",
        HOST_CAPABILITIES_KEY: capabilities,
    }


def _names(tools: list[Any]) -> list[str]:
    return sorted(tool.name for tool in tools)


async def _run_turns(monkeypatch, prompt_builder: PromptBuilder, *turns) -> tuple[_Engine, list[dict[str, Any]]]:
    stored: dict[str, Any] = {}

    async def read(_proxy, thread_id: str):
        return stored.get(thread_id)

    async def commit(_proxy, *, thread_id: str, expected_cycle_id: str, cycle: dict[str, Any]):
        stored[thread_id] = cycle
        return {"committed": True, "cycle_id": cycle["cycle_id"]}

    async def ungated(tools, **_kwargs):
        return list(tools)

    monkeypatch.setattr(RustSecurityProxy, "read_context_cycle", read)
    monkeypatch.setattr(RustSecurityProxy, "commit_context_cycle", commit)
    # 只测宿主能力：浏览器这类受封顶的工具在没有宿主时会被 issues gate 按「问不到」去掉。
    monkeypatch.setattr(agent_node_request, "filter_gated_tools", ungated)
    base = [_fake_tool("pdf_read"), take_screenshot, browser]
    engine = _Engine()
    node = make_agent_node(engine=engine, tools=base + make_deferred_meta_tools(base), prompt_builder=prompt_builder)
    token = current_thread_id.set("thread-host-caps")
    try:
        results = [await node(_state(capabilities)) for capabilities in turns]
    finally:
        current_thread_id.reset(token)
    return engine, results


@pytest.mark.asyncio
async def test_capability_change_inside_the_cycle_keeps_system_and_tool_fingerprints(monkeypatch) -> None:
    engine, (first, second) = await _run_turns(monkeypatch, PromptBuilder(), _ALL, _DEGRADED)

    assert second["context_cycle"]["cycle_id"] == first["context_cycle"]["cycle_id"]
    assert engine.systems[0] == engine.systems[1]
    assert _names(engine.bound[0]) == _names(engine.bound[1])
    assert type(next(tool for tool in engine.bound[1] if tool.name == browser.name)) is BrowserTool
    for name in _FINGERPRINTS:
        assert first["cache_snapshot"][name] == second["cache_snapshot"][name], name


@pytest.mark.asyncio
async def test_cycle_started_without_a_screen_keeps_hiding_it(monkeypatch) -> None:
    engine, (first, second) = await _run_turns(monkeypatch, PromptBuilder(), _DEGRADED, _ALL)

    assert f"- {take_screenshot.name}: " not in engine.systems[0]
    assert engine.systems[0] == engine.systems[1]
    bound_browser = next(tool for tool in engine.bound[0] if tool.name == browser.name)
    assert isinstance(bound_browser, BrowserNoUserSessionTool)
    for name in _FINGERPRINTS:
        assert first["cache_snapshot"][name] == second["cache_snapshot"][name], name


@pytest.mark.asyncio
async def test_pipelines_outside_the_cycle_hide_tools_at_bind_time(monkeypatch) -> None:
    engine, _ = await _run_turns(monkeypatch, PromptBuilder(system_prompt_override="你是测试助手。"), _DEGRADED)

    bound = engine.bound[0]
    assert take_screenshot.name not in _names(bound)
    assert isinstance(next(tool for tool in bound if tool.name == browser.name), BrowserNoUserSessionTool)


@pytest.mark.asyncio
async def test_old_host_without_capabilities_binds_everything(monkeypatch) -> None:
    engine, _ = await _run_turns(monkeypatch, PromptBuilder(system_prompt_override="你是测试助手。"), None)

    assert _names(engine.bound[0]) == sorted(["pdf_read", take_screenshot.name, browser.name])
    assert type(next(tool for tool in engine.bound[0] if tool.name == browser.name)) is BrowserTool


def test_tool_search_follows_the_live_capabilities() -> None:
    catalog = [_fake_tool("pdf_read"), take_screenshot, browser]
    metadata = {"chat_mode": "agent", HOST_CAPABILITIES_KEY: _DEGRADED}
    visible = _visible_tools(catalog, metadata)
    assert _names(visible) == ["browser", "pdf_read"]
    assert isinstance(next(tool for tool in visible if tool.name == browser.name), BrowserNoUserSessionTool)
    assert _names(_visible_tools(catalog, {"chat_mode": "agent", HOST_CAPABILITIES_KEY: _ALL})) == sorted(
        ["pdf_read", take_screenshot.name, browser.name]
    )
