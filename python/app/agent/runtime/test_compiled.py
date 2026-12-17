"""阶段2 接口：``AgentGraph.arun``（I4）与 ``current_node_frame``（I3）。"""

from __future__ import annotations

import asyncio
from contextvars import ContextVar
from typing import Any, TypedDict

import pytest

from app.agent.runtime.builder import AgentGraphBuilder
from app.agent.runtime.constants import END, START
from app.agent.runtime.engine import NodeCall
from app.agent.runtime.events import KIND_GRAPH_END, RunEvent
from app.agent.runtime.node_frame import NodeFrame, current_node_frame
from app.agent.runtime.testing.bounded import bounded

_GRAPH_ID = "frame-test"
_THREAD = "thread-frame"
_LIMIT = 10
_leak: ContextVar[str | None] = ContextVar("test_runtime_leak", default=None)


class _State(TypedDict, total=False):
    count: int
    frames: list[tuple[str, int, str, str | None]]


def _seen(frame: NodeFrame | None) -> tuple[str, int, str, str | None]:
    assert frame is not None
    return (frame.node, frame.step, frame.graph_id, frame.thread_id)


async def bump(state: dict[str, Any]) -> dict[str, Any]:
    return {"count": state.get("count", 0) + 1, "frames": [*state.get("frames", []), _seen(current_node_frame.get())]}


routed: list[tuple[str, int, str, str | None]] = []


def route(state: dict[str, Any]) -> str:
    routed.append(_seen(current_node_frame.get()))
    return "again" if state["count"] < 2 else "stop"


def _graph() -> Any:
    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("bump", bump)
    builder.add_edge(START, "bump")
    builder.add_conditional_edges("bump", route, {"again": "bump", "stop": END})
    return builder.compile()


@pytest.mark.asyncio
async def test_arun_returns_final_state_and_frames_are_scoped() -> None:
    routed.clear()
    events: list[RunEvent] = []

    async def sink(event: RunEvent) -> None:
        events.append(event)

    state = await _graph().arun({"count": 0}, recursion_limit=_LIMIT, event_sink=sink, thread_id=_THREAD)
    assert state["count"] == 2
    assert state["frames"] == [("bump", 1, _GRAPH_ID, _THREAD), ("bump", 2, _GRAPH_ID, _THREAD)]
    assert routed == state["frames"]
    assert current_node_frame.get() is None
    assert events[-1].kind == KIND_GRAPH_END


@pytest.mark.asyncio
async def test_nested_graph_restores_outer_frame() -> None:
    inner = _graph()

    async def outer(state: dict[str, Any]) -> dict[str, Any]:
        before = current_node_frame.get()
        await inner.arun({"count": 0}, recursion_limit=_LIMIT)
        assert current_node_frame.get() is before
        return {"count": 1, "frames": [_seen(before)]}

    builder = AgentGraphBuilder(_State, graph_id="outer")
    graph = builder.add_node("outer", outer).add_edge(START, "outer").add_edge("outer", END).compile()
    state = await graph.arun({"count": 0}, recursion_limit=_LIMIT, thread_id=_THREAD)
    assert state["frames"] == [("outer", 1, "outer", _THREAD)]


@pytest.mark.asyncio
async def test_plain_arun_isolates_contextvars_per_node() -> None:
    """B2：不经 LC 的 ``arun`` 也在复制的 context 里跑节点和路由，写的 contextvar 不漏到下一步和调用方。"""
    seen: list[str | None] = []

    async def write(state: dict[str, Any]) -> dict[str, Any]:
        seen.append(_leak.get())
        _leak.set(f"node-{state.get('count', 0)}")
        return {"count": state.get("count", 0) + 1}

    def leaky_route(state: dict[str, Any]) -> str:
        seen.append(_leak.get())
        _leak.set("router")
        return "again" if state["count"] < 2 else "stop"

    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    builder.add_node("write", write).add_edge(START, "write")
    builder.add_conditional_edges("write", leaky_route, {"again": "write", "stop": END})
    state = await builder.compile().arun({"count": 0}, recursion_limit=_LIMIT)
    assert state["count"] == 2
    assert seen == [None, None, None, None]
    assert _leak.get() is None


@pytest.mark.asyncio
async def test_plain_arun_cancel_runs_finally_and_leaves_no_node_task() -> None:
    started = asyncio.Event()
    cleaned: list[bool] = []

    async def block(_state: dict[str, Any]) -> None:
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            cleaned.append(True)

    builder = AgentGraphBuilder(_State, graph_id=_GRAPH_ID)
    graph = builder.add_node("block", block).add_edge(START, "block").add_edge("block", END).compile()
    before = asyncio.all_tasks()
    task = asyncio.create_task(graph.arun({"count": 0}, recursion_limit=_LIMIT))
    await bounded(started.wait())
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await bounded(task)
    assert cleaned == [True]
    assert {t for t in asyncio.all_tasks() if not t.done()} <= before


@pytest.mark.asyncio
async def test_arun_passes_custom_tracer_to_engine() -> None:
    """阶段2 的 ``BusTracer`` 经 ``arun(tracer=...)`` 接入（对齐方案 a）。"""
    opened: list[tuple[str, int]] = []

    class _Scope:
        async def run_node(self, fn: Any, state: dict[str, Any]) -> Any:
            return await fn(state)

        async def run_router(self, name: str, router: Any, value: dict[str, Any]) -> Any:
            return router(value)

        async def close(self, output: Any, error: BaseException | None) -> None:
            return None

    class _Tracer:
        async def open_node(self, call: NodeCall) -> _Scope:
            opened.append((call.node, call.step))
            return _Scope()

    routed.clear()
    state = await _graph().arun({"count": 0}, recursion_limit=_LIMIT, tracer=_Tracer())
    assert state["count"] == 2
    assert opened == [(START, 0), ("bump", 1), ("bump", 2)]
