"""Engine core 单测（对齐稿 §3.4、§4.3；B7/B8/B9/B10）。

``*_recorded_langgraph_*`` 原是与 langgraph 1.2.16 ``StateGraph`` 的差分，W9 删包时把它当时的结果与报错文案
写成字面值，改实现时不要跟着改期望。小图与记录型 tracer 在 ``testing/engine_fakes.py``。
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.agent.runtime.builder import AgentGraphBuilder
from app.agent.runtime.constants import END, START
from app.agent.runtime.engine import run_graph
from app.agent.runtime.errors import AgentGraphRecursionError, AgentGraphUpdateError
from app.agent.runtime.testing.bounded import bounded
from app.agent.runtime.testing.engine_fakes import CountState as _State
from app.agent.runtime.testing.engine_fakes import RecordingTracer as _RecordingTracer
from app.agent.runtime.testing.engine_fakes import bump as _bump
from app.agent.runtime.testing.engine_fakes import sequential_ids as _ids
from app.agent.runtime.testing.engine_fakes import wire_linear as _wire_linear
from app.primitives.messages import AIMessage, HumanMessage

_GRAPH_ID = "test"
_ROOT = "root"
#: langgraph 1.2.16 的递归超限文案（逐字，含排障链接）。
_RECURSION_TEXT = (
    "Recursion limit of {limit} reached without hitting a stop condition. "
    "You can increase the limit by setting the `recursion_limit` config key.\n"
    "For troubleshooting, visit: https://docs.langchain.com/oss/python/langgraph/errors/GRAPH_RECURSION_LIMIT"
)


async def _outcome(factory: Any) -> tuple[str, Any]:
    try:
        state = await bounded(factory())
    except RecursionError as exc:
        return "recursion", str(exc)
    return "ok", {key: value for key, value in state.items() if key != "messages"}


@pytest.mark.asyncio
async def test_linear_graph_filters_undeclared_keys_and_counts_steps() -> None:
    events: list[dict[str, Any]] = []

    async def sink(event: Any) -> None:
        events.append(event.to_json())

    program = _wire_linear(AgentGraphBuilder(_State, graph_id=_GRAPH_ID), 2).build()
    state = await run_graph(
        program, {"count": 0, "stray": 1}, run_id=_ROOT, recursion_limit=10, event_sink=sink, run_id_factory=_ids()
    )

    assert state == {"messages": [], "count": 2, "trail": ["n0", "n1"]}
    assert [(e["kind"], e.get("node"), e.get("step")) for e in events] == [
        ("graph_start", None, None),
        ("node_start", START, 0),
        ("node_end", START, 0),
        ("node_start", "n0", 1),
        ("node_end", "n0", 1),
        ("node_start", "n1", 2),
        ("node_end", "n1", 2),
        ("graph_end", None, None),
    ]
    assert [e["seq"] for e in events] == list(range(1, len(events) + 1))
    assert events[0]["input_keys"] == ["count", "stray"]
    assert events[2]["update_keys"] == ["count"]
    assert events[4]["update_keys"] == ["count", "trail"]
    assert events[3]["run_id"] == "id1" and events[3]["parent_run_id"] == _ROOT
    assert events[-1]["steps"] == 2


@pytest.mark.asyncio
async def test_node_mutating_its_input_does_not_leak_into_state() -> None:
    def mutate(state: dict[str, Any]) -> None:
        state["count"] = 99

    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("mutate", mutate)
    builder.add_edge(START, "mutate")
    builder.add_edge("mutate", END)
    state = await run_graph(builder.build(), {"count": 1}, run_id=_ROOT, recursion_limit=5)
    assert state["count"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(("size", "limit"), [(1, 1), (1, 2), (3, 2), (3, 3), (3, 4)])
async def test_recursion_boundary(size: int, limit: int) -> None:
    program = _wire_linear(AgentGraphBuilder(_State, graph_id=_GRAPH_ID), size).build()
    kind, detail = await _outcome(lambda: run_graph(program, {"count": 0}, run_id=_ROOT, recursion_limit=limit))
    # 第 limit 个节点跑完后即判超限，所以 size 个节点要 limit > size 才能跑完。
    assert (kind == "ok") == (limit > size)
    if kind == "recursion":
        assert detail.startswith(f"Recursion limit of {limit} reached without hitting a stop condition.")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("size", "limit", "expected"),
    [
        (1, 1, ("recursion", _RECURSION_TEXT.format(limit=1))),
        (1, 2, ("ok", {"count": 1, "trail": ["n0"]})),
        (3, 3, ("recursion", _RECURSION_TEXT.format(limit=3))),
        (3, 4, ("ok", {"count": 3, "trail": ["n0", "n1", "n2"]})),
    ],
)
async def test_recursion_boundary_matches_recorded_langgraph(size: int, limit: int, expected: Any) -> None:
    program = _wire_linear(AgentGraphBuilder(_State, graph_id=_GRAPH_ID), size).build()
    assert await _outcome(lambda: run_graph(program, {"count": 0}, run_id=_ROOT, recursion_limit=limit)) == expected


def _wire_loop(builder: Any, seen: list[list[str]]) -> Any:
    def entry(value: dict[str, Any]) -> str:
        seen.append(sorted(value))
        return "go"

    def again(value: dict[str, Any]) -> str:
        seen.append(sorted(value))
        return "done" if value["count"] >= 3 else "again"

    builder.add_node("work", _bump("work"))
    builder.add_node("tail", _bump("tail"))
    builder.add_conditional_edges(START, entry, {"go": "work"})
    builder.add_conditional_edges("work", again, {"again": "work", "done": "tail"})
    builder.add_edge("tail", END)
    return builder


@pytest.mark.asyncio
async def test_router_sees_raw_node_output_over_state_and_runs_inside_node_scope() -> None:
    seen: list[list[str]] = []
    tracer = _RecordingTracer()
    program = _wire_loop(AgentGraphBuilder(_State, graph_id=_GRAPH_ID), seen).build()
    state = await run_graph(program, {"count": 0, "extra": 1}, run_id=_ROOT, recursion_limit=20, tracer=tracer)

    assert state["trail"] == ["work", "work", "work", "tail"]
    assert seen[0] == ["count", "extra", "messages"]
    assert all("undeclared" in keys for keys in seen[1:])
    assert tracer.log[:7] == [
        ("open", START, 0),
        ("router", START, "entry"),
        ("close", START, None),
        ("open", "work", 1),
        ("node", "work"),
        ("router", "work", "again"),
        ("close", "work", None),
    ]
    assert tracer.calls[0].state == {"count": 0, "extra": 1}


@pytest.mark.asyncio
async def test_conditional_routing_matches_recorded_langgraph() -> None:
    seen: list[list[str]] = []
    program = _wire_loop(AgentGraphBuilder(_State, graph_id=_GRAPH_ID), seen).build()
    state = await run_graph(program, {"count": 0, "extra": 1}, run_id=_ROOT, recursion_limit=20)
    # 没声明的 extra / undeclared 不进 state；START 的路由看到原始输入，节点的路由看到节点原始返回。
    # count 是 4：tail 也是 bump 节点（work 三次 + tail 一次）。
    assert state == {"messages": [], "count": 4, "trail": ["work", "work", "work", "tail"]}
    assert seen == [["count", "extra", "messages"], *[["count", "messages", "trail", "undeclared"]] * 3]


@pytest.mark.asyncio
async def test_router_key_outside_mapping_raises_key_error() -> None:
    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("work", _bump("work"))
    builder.add_conditional_edges(START, lambda _: "nowhere", {"go": "work"})
    builder.add_edge("work", END)
    with pytest.raises(KeyError):
        await run_graph(builder.build(), {"count": 0}, run_id=_ROOT, recursion_limit=5)


@pytest.mark.asyncio
async def test_messages_reducer_assigns_ids_and_appends() -> None:
    async def reply(state: dict[str, Any]) -> dict[str, Any]:
        return {"messages": [AIMessage(content=f"seen {len(state['messages'])}")]}

    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("reply", reply)
    builder.add_edge(START, "reply")
    builder.add_edge("reply", END)
    question = HumanMessage(content="hi")
    state = await run_graph(builder.build(), {"messages": [question]}, run_id=_ROOT, recursion_limit=5)

    assert [m.content for m in state["messages"]] == ["hi", "seen 1"]
    assert all(m.id for m in state["messages"])
    assert question.id == state["messages"][0].id


@pytest.mark.asyncio
async def test_invalid_return_and_empty_input_use_langgraph_wording() -> None:
    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("bad", lambda _: "oops")
    builder.add_edge(START, "bad")
    builder.add_edge("bad", END)
    program = builder.build()
    with pytest.raises(AgentGraphUpdateError, match=r"^Expected dict, got oops\nFor troubleshooting"):
        await run_graph(program, {"count": 0}, run_id=_ROOT, recursion_limit=5)
    with pytest.raises(AgentGraphUpdateError, match="^Received no input for __start__$"):
        await run_graph(program, None, run_id=_ROOT, recursion_limit=5)
    with pytest.raises(ValueError, match="recursion_limit must be at least 1"):
        await run_graph(program, {"count": 0}, run_id=_ROOT, recursion_limit=0)


@pytest.mark.asyncio
async def test_node_exception_is_reraised_unchanged() -> None:
    boom = RuntimeError("boom")
    events: list[dict[str, Any]] = []

    async def fail(state: dict[str, Any]) -> None:
        raise boom

    async def sink(event: Any) -> None:
        events.append(event.to_json())

    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("fail", fail)
    builder.add_edge(START, "fail")
    builder.add_edge("fail", END)
    tracer = _RecordingTracer()
    with pytest.raises(RuntimeError) as caught:
        await run_graph(builder.build(), {"count": 0}, run_id=_ROOT, recursion_limit=5, tracer=tracer, event_sink=sink)
    assert caught.value is boom
    assert tracer.log[-1] == ("close", "fail", "RuntimeError")
    assert events[-1] | {"seq": 0} == {
        "schema": "se.run_event/1",
        "seq": 0,
        "kind": "graph_error",
        "run_id": _ROOT,
        "graph_id": _GRAPH_ID,
        "node": "fail",
        "step": 1,
        "error_kind": "exception",
    }


@pytest.mark.asyncio
async def test_recursion_error_event_and_type() -> None:
    events: list[dict[str, Any]] = []

    async def sink(event: Any) -> None:
        events.append(event.to_json())

    program = _wire_linear(AgentGraphBuilder(_State, graph_id=_GRAPH_ID), 2).build()
    with pytest.raises(AgentGraphRecursionError) as caught:
        await run_graph(program, {"count": 0}, run_id=_ROOT, recursion_limit=1, event_sink=sink)
    assert isinstance(caught.value, RecursionError)
    assert caught.value.node == "n1"
    assert (events[-1]["kind"], events[-1]["error_kind"], events[-1]["step"]) == ("graph_error", "recursion", 2)


@pytest.mark.asyncio
async def test_cancel_propagates_runs_finally_and_reports_cancelled() -> None:
    started = asyncio.Event()
    cleaned: list[bool] = []
    events: list[dict[str, Any]] = []

    async def block(state: dict[str, Any]) -> None:
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            cleaned.append(True)

    async def sink(event: Any) -> None:
        events.append(event.to_json())

    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("block", block)
    builder.add_edge(START, "block")
    builder.add_edge("block", END)
    tracer = _RecordingTracer()
    task = asyncio.create_task(
        run_graph(builder.build(), {"count": 0}, run_id=_ROOT, recursion_limit=5, tracer=tracer, event_sink=sink)
    )
    await bounded(started.wait())
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await bounded(task)
    assert cleaned == [True]
    assert tracer.log[-1] == ("close", "block", "CancelledError")
    assert (events[-1]["kind"], events[-1]["node"], events[-1]["error_kind"]) == ("graph_error", "block", "cancelled")
