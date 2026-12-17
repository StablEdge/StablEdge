"""agent 节点按上下文周期复用 system 快照段。"""

from __future__ import annotations

import re
from typing import Any

import pytest

from app.agent.nodes.agent_node import make_agent_node
from app.agent.prompts import PromptBuilder
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage
from app.primitives.tools import StructuredTool
from app.runtime.context import current_thread_id
from app.security_proxy import RustSecurityProxy
from app.tools.deferred_tools import make_deferred_meta_tools


class _Bound:
    def __init__(self, recorder: list[str]) -> None:
        self._recorder = recorder

    def bind(self, **_kwargs):
        return self

    async def ainvoke(self, messages):
        system = messages[0]
        assert isinstance(system, SystemMessage)
        self._recorder.append(str(system.content))
        return AIMessage(content="ok")


class _Engine:
    def __init__(self, recorder: list[str]) -> None:
        self._recorder = recorder
        self.bound: list[list[str]] = []

    async def get_model(self, _model_id):
        engine = self

        class _LLM:
            def bind_tools(self, tools):
                engine.bound.append(sorted(tool.name for tool in tools))
                return _Bound(engine._recorder)

        return _LLM()

    async def get_model_profile(self, _model_id):
        return {"context_window": 200_000}


def _state(memory: str, **extra: Any) -> dict[str, Any]:
    return {
        "messages": [HumanMessage(content="你好")],
        "model_config": {"agent": "test-model"},
        "active_skills": [],
        "iteration": 0,
        "chat_mode": "agent",
        "long_term_memory": memory,
        **extra,
    }


@pytest.mark.asyncio
async def test_memory_change_waits_for_the_next_cycle(monkeypatch) -> None:
    stored: dict[str, Any] = {}

    async def read(_proxy, thread_id: str):
        return stored.get(thread_id)

    async def commit(_proxy, *, thread_id: str, expected_cycle_id: str, cycle: dict[str, Any]):
        stored[thread_id] = cycle
        return {"committed": True, "cycle_id": cycle["cycle_id"]}

    monkeypatch.setattr(RustSecurityProxy, "read_context_cycle", read)
    monkeypatch.setattr(RustSecurityProxy, "commit_context_cycle", commit)
    systems: list[str] = []
    node = make_agent_node(engine=_Engine(systems), tools=[], prompt_builder=PromptBuilder())
    token = current_thread_id.set("thread-cycle")
    try:
        first = await node(_state("- 用 pnpm"))
        second = await node(_state("- 改用 npm"))
    finally:
        current_thread_id.reset(token)

    assert first["context_cycle"] == stored["thread-cycle"]
    assert second["context_cycle"]["cycle_id"] == first["context_cycle"]["cycle_id"]
    assert systems[0] == systems[1]
    assert "用 pnpm" in systems[1] and "改用 npm" not in systems[1]

    snapshot = second["cache_snapshot"]
    for name in (
        "system_fingerprint",
        "tools_fingerprint",
        "history_prefix_fingerprint",
        "model_fingerprint",
        "request_options_fingerprint",
        "scope_fingerprint",
        "instruction_snapshot_fingerprint",
        "structure_fingerprint",
    ):
        assert re.fullmatch(r"sha256:[0-9a-f]{64}", snapshot[name]), name


def _fake_tool(name: str) -> StructuredTool:
    async def _run(path: str) -> str:
        return path

    return StructuredTool.from_function(coroutine=_run, name=name, description=f"{name} 工具")


async def _bind_once(monkeypatch, prompt_builder: PromptBuilder) -> tuple[list[str], str]:
    async def read(_proxy, _thread_id: str):
        return None

    async def commit(_proxy, *, thread_id: str, expected_cycle_id: str, cycle: dict[str, Any]):
        return {"committed": True, "cycle_id": cycle["cycle_id"]}

    monkeypatch.setattr(RustSecurityProxy, "read_context_cycle", read)
    monkeypatch.setattr(RustSecurityProxy, "commit_context_cycle", commit)
    base = [_fake_tool("pdf_read"), _fake_tool("office"), _fake_tool("secret_env")]
    tools = base + make_deferred_meta_tools(base)
    systems: list[str] = []
    engine = _Engine(systems)
    node = make_agent_node(engine=engine, tools=tools, prompt_builder=prompt_builder)
    token = current_thread_id.set("thread-deferred")
    try:
        await node(_state(""))
    finally:
        current_thread_id.reset(token)
    return engine.bound[0], systems[0]


@pytest.mark.asyncio
async def test_low_frequency_tools_are_deferred_in_cycle_pipelines(monkeypatch) -> None:
    bound, system = await _bind_once(monkeypatch, PromptBuilder())

    assert bound == ["call_deferred_tool", "pdf_read", "tool_search"]
    assert "<deferred_tools>" in system
    assert "- office: " in system and "- secret_env: " in system


@pytest.mark.asyncio
async def test_mode_switch_inside_the_cycle_keeps_system_and_tools(monkeypatch) -> None:
    stored: dict[str, Any] = {}

    async def read(_proxy, thread_id: str):
        return stored.get(thread_id)

    async def commit(_proxy, *, thread_id: str, expected_cycle_id: str, cycle: dict[str, Any]):
        stored[thread_id] = cycle
        return {"committed": True, "cycle_id": cycle["cycle_id"]}

    monkeypatch.setattr(RustSecurityProxy, "read_context_cycle", read)
    monkeypatch.setattr(RustSecurityProxy, "commit_context_cycle", commit)
    base = [_fake_tool("pdf_read"), _fake_tool("write_note")]
    systems: list[str] = []
    engine = _Engine(systems)
    node = make_agent_node(engine=engine, tools=base + make_deferred_meta_tools(base), prompt_builder=PromptBuilder())
    token = current_thread_id.set("thread-mode")
    try:
        agent = await node(_state("", mode_signature="agent:lite"))
        chat = await node(_state("", chat_mode="chat", mode_signature="chat"))
        complex_ = await node(_state("", harness=True, mode_signature="agent:complex"))
    finally:
        current_thread_id.reset(token)

    assert chat["context_cycle"]["cycle_id"] == agent["context_cycle"]["cycle_id"]
    assert engine.bound[0] == engine.bound[1] == ["call_deferred_tool", "pdf_read", "tool_search", "write_note"]
    assert systems[0] == systems[1]
    assert chat["cache_snapshot"]["mode_signature"] == "agent:lite"
    # Complex 的任务说明书写在 system 里：进出 Complex 开新周期，按当前模式重建。
    assert complex_["context_cycle"]["cycle_id"] != agent["context_cycle"]["cycle_id"]
    assert complex_["cache_snapshot"]["mode_signature"] == "agent:complex"


@pytest.mark.asyncio
async def test_pipelines_outside_the_cycle_bind_every_tool(monkeypatch) -> None:
    bound, system = await _bind_once(monkeypatch, PromptBuilder(system_prompt_override="你是测试助手。"))

    assert bound == ["office", "pdf_read", "secret_env"]
    assert "<deferred_tools>" not in system
