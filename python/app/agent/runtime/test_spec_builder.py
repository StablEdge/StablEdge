"""``GraphSpec`` / ``AgentGraphBuilder`` / ``StateSchema`` 单测（对齐稿 §3.1～§3.3、§4.1）。"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Annotated, Any, TypedDict

import pytest

from app.agent.runtime.builder import AgentGraphBuilder, graph_id_for
from app.agent.runtime.constants import END, GRAPH_ID_FORK, GRAPH_ID_PRIMARY, SCHEMA_GRAPH_SPEC, START
from app.agent.runtime.errors import AgentGraphBuildError, AgentGraphUpdateError
from app.agent.runtime.reducers import add_messages
from app.agent.runtime.schema import StateSchema
from app.agent.runtime.spec import GraphSpec

_GRAPH_ID = "test"


class _State(TypedDict, total=False):
    messages: Annotated[list[Any], add_messages]
    tags: Annotated[Sequence[str], lambda a, b: [*a, *b]]
    count: int


def _one_arg_reducer(a: Any) -> Any:
    return a


class _Bad(TypedDict):
    items: Annotated[list[Any], _one_arg_reducer]


def _noop(state: dict[str, Any]) -> None:
    return None


def route_choice(state: dict[str, Any]) -> str:
    return "a"


def _sample() -> AgentGraphBuilder:
    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("a", _noop)
    builder.add_node("b", _noop)
    builder.add_conditional_edges(START, route_choice, {"a": "a", "b": "b"})
    builder.add_edge("a", "b")
    builder.add_conditional_edges("b", lambda _: "end", {"again": "a", "end": END})
    return builder


def test_spec_json_shape_and_round_trip() -> None:
    spec = _sample().build().spec
    payload = spec.to_json()
    assert payload == {
        "schema": SCHEMA_GRAPH_SPEC,
        "graph_id": _GRAPH_ID,
        "nodes": ["a", "b"],
        "edges": [
            {"from": START, "router": "route_choice", "map": {"a": "a", "b": "b"}},
            {"from": "a", "to": "b"},
            {"from": "b", "router": "condition", "map": {"again": "a", "end": END}},
        ],
    }
    assert GraphSpec.from_json(json.loads(json.dumps(payload))) == spec


def test_builder_methods_chain_and_expose_node_names() -> None:
    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    assert builder.add_node("a", _noop) is builder
    assert builder.add_edge(START, "a") is builder
    assert builder.add_edge("a", END).build().node_names == ("a",)


@pytest.mark.parametrize(
    ("wire", "message"),
    [
        (lambda b: b.add_node(START, _noop), "is reserved"),
        (lambda b: b.add_node("x|y", _noop), "reserved character"),
        (lambda b: b.add_node("x:y", _noop), "reserved character"),
        (lambda b: b.add_node("a", _noop).add_node("a", _noop), "already present"),
        (lambda b: b.add_node("a", "not callable"), "必须是函数"),
        (lambda b: b.add_edge(END, "a"), "END cannot be a start node"),
        (lambda b: b.add_edge("a", START), "START cannot be an end node"),
        (lambda b: b.add_conditional_edges("a", route_choice), "映射"),
    ],
)
def test_builder_rejects_invalid_calls(wire: Any, message: str) -> None:
    with pytest.raises(AgentGraphBuildError, match=message):
        wire(AgentGraphBuilder(_State, graph_id=_GRAPH_ID))


def _only(*nodes: str) -> AgentGraphBuilder:
    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    for node in nodes:
        builder.add_node(node, _noop)
    return builder


@pytest.mark.parametrize(
    ("builder", "message"),
    [
        (_only("a").add_edge("a", END), "entrypoint"),
        (_only("a").add_edge(START, "a"), "没有出边"),
        (_only("a").add_edge(START, "a").add_edge("a", "ghost"), "unknown node `ghost`"),
        (_only("a").add_edge(START, "a").add_edge("ghost", END).add_edge("a", END), "unknown node 'ghost'"),
        (_only("a").add_edge(START, "a").add_edge("a", END).add_edge("a", END), "多条出边"),
        (_only("a", "b").add_edge(START, "a").add_edge("a", "a").add_edge("b", END), "到不了 END"),
        (_only("a").add_edge(START, "a").add_conditional_edges("a", route_choice, {"x": "nope"}), "nope"),
    ],
)
def test_build_validates_topology(builder: AgentGraphBuilder, message: str) -> None:
    with pytest.raises(AgentGraphBuildError, match=message):
        builder.build()


def test_schema_parses_reducers_and_initial_values() -> None:
    schema = StateSchema.from_typed_dict(_State)
    assert schema.keys == ("messages", "tags", "count")
    assert set(schema.reducers) == {"messages", "tags"}
    assert schema.initial_state() == {"messages": [], "tags": []}


def test_schema_filters_undeclared_keys_and_applies_reducers() -> None:
    schema = StateSchema.from_typed_dict(_State)
    state = schema.initial_state()
    updates = schema.updates_from({"tags": ["x"], "count": 1, "stray": True})
    assert updates == [("tags", ["x"]), ("count", 1)]
    merged = schema.apply(state, updates)
    assert merged == {"messages": [], "tags": ["x"], "count": 1}
    assert state == {"messages": [], "tags": []}
    assert schema.updates_from(None) == []
    with pytest.raises(AgentGraphUpdateError):
        schema.updates_from(["not", "a", "dict"])


def test_schema_rejects_reducer_with_wrong_arity() -> None:
    with pytest.raises(ValueError, match=r"Invalid reducer signature\. Expected \(a, b\) -> c\."):
        StateSchema.from_typed_dict(_Bad)


def test_agent_state_declares_messages_reducer() -> None:
    from app.agent.state import AgentState

    schema = StateSchema.from_typed_dict(AgentState)
    assert "messages" in schema.reducers
    assert schema.initial_state() == {"messages": []}
    assert len(schema.keys) == len(AgentState.__annotations__)


def test_graph_id_uses_pipeline_name_for_children() -> None:
    assert graph_id_for(primary=True, pipeline="subagent") == GRAPH_ID_PRIMARY
    assert graph_id_for(primary=False, pipeline="subagent") == "subagent"
    assert graph_id_for(primary=False, pipeline=None) == GRAPH_ID_FORK
