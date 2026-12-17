"""``LcEventReplay``：LC 事件 dict → BusEvent 的对应规则（2-3 迁移 85 个用例的前提）。"""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from app.agent.eventbus.constants import (
    DATA_CHUNK,
    DATA_ERROR_MESSAGE,
    DATA_HIDDEN,
    DATA_INPUT,
    DATA_OUTPUT,
    KIND_CUSTOM,
    KIND_MODEL_DELTA,
    KIND_MODEL_START,
    KIND_TOOL_ERROR,
    KIND_TOOL_START,
    SCOPE_SUBAGENT,
)
from app.agent.eventbus.graph_run import open_graph_run
from app.agent.eventbus.testing import LcBridgeRun, LcEventReplay, LcReplayGraph, LcReplayMixin
from app.agent.runtime.events import KIND_GRAPH_START, KIND_NODE_START

_TAG = "hidden-tag"


def _replay() -> LcEventReplay:
    return LcEventReplay(hidden_tags=frozenset({_TAG}), worker_tools={"subagent_tool": SCOPE_SUBAGENT})


def test_chain_events_split_into_graph_and_node() -> None:
    root, node = _replay().convert_all(
        [
            {"event": "on_chain_start", "name": "LangGraph", "run_id": "r0"},
            {"event": "on_chain_start", "name": "agent", "run_id": "r1", "metadata": {"langgraph_step": 2}},
        ]
    )
    assert (root.kind, root.seq) == (KIND_GRAPH_START, 1)
    assert (node.kind, node.node, node.step, node.seq) == (KIND_NODE_START, "agent", 2, 2)


def test_model_events_keep_chunk_and_hidden_tag() -> None:
    chunk = object()
    start, delta = _replay().convert_all(
        [
            {"event": "on_chat_model_start", "name": "m", "run_id": "m1", "tags": [_TAG]},
            {"event": "on_chat_model_stream", "name": "m", "run_id": "m1", "data": {"chunk": chunk}},
        ]
    )
    assert start.kind == KIND_MODEL_START and start.data[DATA_HIDDEN] is True
    assert delta.kind == KIND_MODEL_DELTA and delta.data[DATA_CHUNK] is chunk
    assert DATA_HIDDEN not in delta.data


def test_metadata_round_trips_through_merged_metadata() -> None:
    meta = {"langgraph_node": "tools", "tool_call_id": "call-1", "deferred": True}
    (event,) = _replay().convert_all([{"event": "on_tool_start", "name": "t", "run_id": "x", "metadata": meta}])
    assert event.kind == KIND_TOOL_START
    assert (event.node, event.tool_call_id) == ("tools", "call-1")
    assert event.merged_metadata() == meta


def test_tool_error_carries_described_message() -> None:
    (event,) = _replay().convert_all([{"event": "on_tool_error", "name": "t", "data": {"error": ValueError("bad")}}])
    assert event.kind == KIND_TOOL_ERROR
    assert event.data[DATA_ERROR_MESSAGE] == "bad"


def test_subtree_events_get_worker_scope() -> None:
    replay = _replay()
    _, child = replay.convert_all(
        [
            {
                "event": "on_tool_start",
                "name": "subagent_tool",
                "run_id": "sa",
                "metadata": {"subagent_worker_id": "w-9"},
            },
            {"event": "on_custom_event", "name": "worker_done", "parent_ids": ["sa"], "data": {"ok": 1}},
        ]
    )
    assert child.kind == KIND_CUSTOM
    worker = child.in_scope(frozenset({SCOPE_SUBAGENT}))
    assert worker is not None and worker.worker_id == "w-9"


def test_subtree_node_events_get_worker_scope() -> None:
    replay = _replay()
    _, node = replay.convert_all(
        [
            {"event": "on_tool_start", "name": "subagent_tool", "run_id": "sa"},
            {"event": "on_chain_start", "name": "agent", "run_id": "n1", "parent_ids": ["root", "sa"]},
        ]
    )
    assert node.kind == KIND_NODE_START
    assert node.in_scope(frozenset({SCOPE_SUBAGENT})) is not None


def test_missing_tool_keys_are_not_filled() -> None:
    # 消费端用自己的缺省值（{} / ""），和改造前读 LC dict 时一致；补 None 会变成 "None" 文本。
    start, end = _replay().convert_all(
        [
            {"event": "on_tool_start", "name": "t", "run_id": "x"},
            {"event": "on_tool_end", "name": "t", "run_id": "x"},
        ]
    )
    assert DATA_INPUT not in start.data
    assert DATA_INPUT not in end.data and DATA_OUTPUT not in end.data


class _Graph(LcReplayMixin):
    def __init__(self, events: list[dict]) -> None:
        self.events = events
        self.config: object = None

    def astream_events(self, _state: dict, *, config: object = None, version: str = "v2"):
        self.config = config

        async def _iter():
            for event in self.events:
                yield event

        return _iter()


_ROOT_START = {"event": "on_chain_start", "name": "LangGraph", "run_id": "root"}
_ROOT_END = {"event": "on_chain_end", "name": "LangGraph", "run_id": "root", "data": {"output": {"k": 1}}}
_CHILD_END = {
    "event": "on_chain_end",
    "name": "LangGraph",
    "run_id": "inner",
    "parent_ids": ["root"],
    "data": {"output": {"k": 2}},
}


@pytest.mark.asyncio
async def test_bridge_run_takes_final_state_from_anchored_root() -> None:
    graph = _Graph([_ROOT_START, _CHILD_END, _ROOT_END])
    run = open_graph_run(graph, {}, config={"c": 1})
    kinds = [event.kind async for event in run]
    assert kinds[0] == KIND_GRAPH_START and len(kinds) == 3
    assert run.final_state == {"k": 1}
    assert graph.config == {"c": 1}


@pytest.mark.asyncio
async def test_bridge_run_without_root_end_has_no_state() -> None:
    run = LcBridgeRun(_Graph([_ROOT_START]).astream_events({}))
    assert [event.kind async for event in run] == [KIND_GRAPH_START]
    assert run.final_state is None


def test_open_graph_run_looks_at_class_not_instance() -> None:
    # MagicMock 实例上什么属性都有；只看类，就不会把它当成会 open_bus_run 的图。
    mock = MagicMock()
    with pytest.raises(TypeError):
        open_graph_run(mock, {}, config=None)
    mock.open_bus_run.assert_not_called()
    wrapped = LcReplayGraph(_Graph([]))
    assert isinstance(open_graph_run(wrapped, {}, config=None), LcBridgeRun)
    assert wrapped.events == []
