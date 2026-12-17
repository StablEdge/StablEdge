"""``EventBus`` 与 ``scope``：盖 seq、关闭语义、scope 栈、detached、失败静默。"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.agent.eventbus.bus import EventBus
from app.agent.eventbus.constants import (
    KIND_CUSTOM,
    SCHEMA_BUS_EVENT,
    SCOPE_GRAPH,
    SCOPE_NODE,
    SCOPE_SUBAGENT,
    SCOPE_TOOL,
)
from app.agent.eventbus.dispatch import NoEventTargetError, dispatch
from app.agent.eventbus.events import BusEvent
from app.agent.eventbus.scope import current_position, detach_context, emit, run_scope, use_bus
from app.agent.eventbus.testing import failing_bus
from app.agent.runtime.node_frame import NodeFrame, entered_node

_FRAME = NodeFrame("root-1", "node-1", "tools", 3, "primary", "thread-1")


async def _drain(bus: EventBus) -> list[BusEvent]:
    return [event async for event in bus.stream()]


@pytest.mark.asyncio
async def test_seq_is_stamped_in_emit_order_and_close_drains() -> None:
    bus = EventBus()
    with use_bus(bus):
        emit(KIND_CUSTOM, "a")
        emit(KIND_CUSTOM, "b")
    bus.close()
    bus.close()  # 幂等
    events = await _drain(bus)
    assert [(e.seq, e.name) for e in events] == [(1, "a"), (2, "b")]


@pytest.mark.asyncio
async def test_close_with_error_raises_after_draining() -> None:
    bus = EventBus()
    bus.emit(BusEvent(kind=KIND_CUSTOM, run_id="r", name="x"))
    bus.close(RuntimeError("boom"))
    seen: list[str] = []
    with pytest.raises(RuntimeError, match="boom"):
        async for event in bus.stream():
            seen.append(event.name)
    assert seen == ["x"]


@pytest.mark.asyncio
async def test_emit_after_close_is_dropped() -> None:
    bus = EventBus()
    bus.close()
    bus.emit(BusEvent(kind=KIND_CUSTOM, run_id="r", name="late"))
    assert await _drain(bus) == []


@pytest.mark.asyncio
async def test_emit_from_worker_thread_keeps_loop_order() -> None:
    bus = EventBus()
    with use_bus(bus):
        emit(KIND_CUSTOM, "loop")
        await asyncio.to_thread(emit, KIND_CUSTOM, "thread")
        await asyncio.sleep(0)
    bus.close()
    assert [e.name for e in await _drain(bus)] == ["loop", "thread"]


@pytest.mark.asyncio
async def test_no_target_is_noop() -> None:
    emit(KIND_CUSTOM, "nowhere")  # 不抛
    assert current_position().scopes == ()


@pytest.mark.asyncio
async def test_scopes_include_frame_and_pushed_layers() -> None:
    bus = EventBus()
    with use_bus(bus), entered_node(_FRAME), run_scope(SCOPE_TOOL, "read_file", tool_call_id="call-1"):
        await dispatch("todo_update", {"todos": []})
    bus.close()
    (event,) = await _drain(bus)
    assert [s.kind for s in event.scopes] == [SCOPE_GRAPH, SCOPE_NODE, SCOPE_TOOL]
    assert (event.node, event.step, event.graph_id, event.tool_call_id) == ("tools", 3, "primary", "call-1")
    assert event.run_id == event.scopes[-1].run_id
    assert event.parent_run_id == "node-1"
    payload = event.to_json()
    assert payload["schema"] == SCHEMA_BUS_EVENT
    assert payload["data"] == {"todos": []}


@pytest.mark.asyncio
async def test_detached_scope_routes_to_sink_and_drops_parent_layers() -> None:
    bus = EventBus()
    captured: list[BusEvent] = []
    with use_bus(bus), entered_node(_FRAME):
        with run_scope(SCOPE_SUBAGENT, "bg", worker_id="w-1", detached=True, sink=captured.append):
            await dispatch("worker_done", {"ok": True})
        with run_scope(SCOPE_SUBAGENT, "silent", detached=True):
            await dispatch("worker_done", {})
    bus.close()
    assert await _drain(bus) == []
    (event,) = captured
    assert [s.kind for s in event.scopes] == [SCOPE_SUBAGENT]
    assert event.node == ""


@pytest.mark.asyncio
async def test_detach_context_clears_target_in_copied_context() -> None:
    bus = EventBus()

    async def background() -> None:
        detach_context()
        await dispatch("compact_done", {})

    with use_bus(bus), run_scope(SCOPE_TOOL, "sleep"):
        await asyncio.create_task(background())
        await dispatch("visible", {})
    bus.close()
    assert [e.name for e in await _drain(bus)] == ["visible"]


@pytest.mark.asyncio
async def test_dispatch_never_raises() -> None:
    class _Broken:
        closed = False

        def emit(self, event: Any) -> None:
            raise RuntimeError("sink down")

    with use_bus(_Broken()):
        await dispatch("usage_update", {"call_tokens": 1}, warn=True)


@pytest.mark.asyncio
async def test_strict_dispatch_raises_without_target_or_on_sink_failure() -> None:
    """卡片类调用点（审批、提问、画布 RPC）发不出去要立刻抛，不白等到超时。"""
    bus = EventBus()
    with use_bus(bus):
        await dispatch("tool_permission_request", {"id": "a"}, strict=True)
        with run_scope(SCOPE_SUBAGENT, "silent", detached=True), pytest.raises(NoEventTargetError):
            await dispatch("ask_user_question", {}, strict=True)
    bus.close()
    assert [e.name for e in await _drain(bus)] == ["tool_permission_request"]

    with failing_bus():
        await dispatch("usage_update", {})
        with pytest.raises(RuntimeError):
            await dispatch("task_graph_op", {}, strict=True)
