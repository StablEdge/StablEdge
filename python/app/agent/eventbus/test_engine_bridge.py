"""``engine_bridge``：图事件套 BusEvent、节点 context 隔离（B2）、config 注入（B1 过渡）、RunContext。"""

from __future__ import annotations

from contextvars import ContextVar
from typing import Any, TypedDict

import pytest

from app.agent.eventbus.bus import EventBus
from app.agent.eventbus.constants import KIND_CUSTOM, SCOPE_GRAPH, SCOPE_NODE
from app.agent.eventbus.dispatch import dispatch
from app.agent.eventbus.engine_bridge import run_graph_on_bus
from app.agent.eventbus.events import BusEvent
from app.agent.eventbus.run_context import RunContext, current_run_context, use_run_context
from app.agent.eventbus.scope import use_bus
from app.agent.runtime.builder import AgentGraphBuilder
from app.agent.runtime.constants import END, METADATA_NODE_KEY, START
from app.agent.runtime.events import KIND_GRAPH_END, KIND_GRAPH_START, KIND_NODE_END, KIND_NODE_START

_LIMIT = 10
_leak: ContextVar[str] = ContextVar("test_leak", default="")


class _State(TypedDict, total=False):
    seen: list[str]


async def first(state: dict[str, Any]) -> dict[str, Any]:
    _leak.set("set-in-first")
    await dispatch("todo_update", {"from": "first"})
    return {"seen": [*state.get("seen", []), f"first:{current_run_context().thread_id}"]}


async def second(state: dict[str, Any], config: dict[str, Any]) -> dict[str, Any]:
    node = config["metadata"][METADATA_NODE_KEY]
    return {"seen": [*state.get("seen", []), f"second:{_leak.get()}:{node}:{config['metadata']['k']}"]}


def _graph(graph_id: str = "primary") -> Any:
    builder = AgentGraphBuilder(_State, graph_id=graph_id)
    builder.add_node("first", first).add_node("second", second)
    builder.add_edge(START, "first").add_edge("first", "second").add_edge("second", END)
    return builder.compile()


async def _run(graph: Any) -> tuple[dict[str, Any], list[BusEvent]]:
    bus = EventBus()
    with use_bus(bus), use_run_context(RunContext(thread_id="thread-1", request={"k": "v"})):
        state = await run_graph_on_bus(graph, {"seen": []}, recursion_limit=_LIMIT)
    bus.close()
    return state, [event async for event in bus.stream()]


@pytest.mark.asyncio
async def test_nodes_are_isolated_and_config_is_injected() -> None:
    state, _ = await _run(_graph())
    assert state["seen"] == ["first:thread-1", "second::second:v"]
    assert _leak.get() == ""


@pytest.mark.asyncio
async def test_graph_events_are_wrapped_in_order() -> None:
    _, events = await _run(_graph())
    kinds = [(e.kind, e.name) for e in events]
    assert kinds[0] == (KIND_GRAPH_START, "primary")
    assert kinds[-1] == (KIND_GRAPH_END, "primary")
    assert (KIND_CUSTOM, "todo_update") in kinds
    starts = [e for e in events if e.kind == KIND_NODE_START]
    assert [e.node for e in starts] == [START, "first", "second"]
    custom = next(e for e in events if e.kind == KIND_CUSTOM)
    assert (custom.node, custom.step) == ("first", 1)
    assert [s.kind for s in custom.scopes] == [SCOPE_GRAPH, SCOPE_NODE]
    first_start = starts[1]
    assert custom.parent_run_id == first_start.scopes[0].run_id
    assert custom.run_id == first_start.run_id
    assert first_start.run is not None and first_start.run.kind == KIND_NODE_START
    ends = [e for e in events if e.kind == KIND_NODE_END]
    assert all(e.parent_run_id == events[0].run_id for e in ends)
    assert [e.seq for e in events] == list(range(1, len(events) + 1))


@pytest.mark.asyncio
async def test_nested_graph_scopes_hang_under_outer_node() -> None:
    inner = _graph("fork")

    async def outer(state: dict[str, Any]) -> dict[str, Any]:
        await run_graph_on_bus(inner, {"seen": []}, recursion_limit=_LIMIT)
        return {"seen": ["outer"]}

    builder = AgentGraphBuilder(_State, graph_id="primary")
    builder.add_node("outer", outer).add_edge(START, "outer").add_edge("outer", END)
    _, events = await _run(builder.compile())
    inner_custom = next(e for e in events if e.kind == KIND_CUSTOM)
    assert [(s.kind, s.name) for s in inner_custom.scopes] == [
        (SCOPE_GRAPH, "primary"),
        (SCOPE_NODE, "outer"),
        (SCOPE_GRAPH, "fork"),
        (SCOPE_NODE, "first"),
    ]
    assert inner_custom.graph_id == "fork"
    inner_start = next(e for e in events if e.kind == KIND_GRAPH_START and e.name == "fork")
    assert [s.name for s in inner_start.scopes] == ["primary", "outer", "fork"]
