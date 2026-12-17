"""仅测试用：把现有测试里伪造的 LC ``astream_events`` dict 转成 ``BusEvent``（阶段2 对齐稿 §7.3）。

约 85 个消费端用例的输入是手写的 LC 事件 dict，期望的 SSE 帧不动；2-3 把消费端改成读 ``BusEvent`` 后，
这些用例只在输入处套一层 ``LcEventReplay``。不进生产路径，不 import ``langchain_core``。对应规则：

- ``on_chain_*``：名字是 ``LangGraph`` 的是根图（``graph_*``），其余是节点（``node_*``）；
- ``on_chat_model_*`` → ``model_*``；tags 带隐藏标记的 → ``data.hidden``；用例 dict 的 ``bus_data`` 原样并进 ``data``；
- ``on_tool_*`` → ``tool_*``；``on_tool_error`` 的 ``data.error`` 经 ``describe_tool_error`` 变成说明文本；
- ``on_custom_event`` → ``custom``；
- ``metadata`` 整个放进 ``RunContext.request``，``merged_metadata()`` 原样取回；``langgraph_node`` /
  ``langgraph_step`` / ``tool_call_id`` 另外落到 ``node`` / ``step`` / ``tool_call_id``；
- ``parent_ids`` 命中此前某个子代理 / 团队成员工具 run 的，``scopes`` 里插入对应的 worker scope。

``LcBridgeRun`` 把一条 LC 事件流包成 ``GraphRun``（终态取根 ``on_chain_end`` 的 output）；假图继承
``LcReplayMixin``（或用 ``LcReplayGraph`` 包一层）就成了消费端认的图对象（``graph_run.open_graph_run``）。
"""

from __future__ import annotations

import itertools
import uuid
from collections.abc import AsyncIterator, Iterable, Iterator, Mapping
from contextlib import contextmanager
from typing import Any, Final
from unittest.mock import patch

from app.agent.eventbus import constants as ebc
from app.agent.eventbus.events import BusEvent, Scope
from app.agent.eventbus.run_context import RunContext
from app.agent.runtime.constants import GRAPH_ID_PRIMARY, GRAPH_RUN_NAME, METADATA_NODE_KEY, METADATA_STEP_KEY
from app.agent.runtime.events import KIND_GRAPH_END, KIND_GRAPH_START, KIND_NODE_END, KIND_NODE_START, RunEvent

_LC_CHAIN_START: Final = "on_chain_start"
_LC_CHAIN_END: Final = "on_chain_end"
_LC_MODEL: Final = {
    "on_chat_model_start": ebc.KIND_MODEL_START,
    "on_chat_model_stream": ebc.KIND_MODEL_DELTA,
    "on_chat_model_end": ebc.KIND_MODEL_END,
}
_LC_TOOL: Final = {
    "on_tool_start": ebc.KIND_TOOL_START,
    "on_tool_end": ebc.KIND_TOOL_END,
    "on_tool_error": ebc.KIND_TOOL_ERROR,
}
_LC_CUSTOM: Final = "on_custom_event"
_LC_INPUT: Final = "input"
_LC_OUTPUT: Final = "output"
_LC_ERROR: Final = "error"
_LC_STREAM_VERSION: Final = "v2"
_SINK_CLOSED: Final = "event sink closed"


class LcEventReplay:
    """有状态：记住见过的 worker 工具 run，后续事件按 ``parent_ids`` 挂到它下面。``seq`` 按转换顺序盖。"""

    def __init__(
        self,
        *,
        graph_id: str = GRAPH_ID_PRIMARY,
        root_run_id: str | None = None,
        hidden_tags: frozenset[str] | None = None,
        worker_tools: Mapping[str, str] | None = None,
    ) -> None:
        # 懒导入：这两个模块在 import 链上依赖 eventbus。
        from app.agent.context.compact_summary import COMPACT_SUMMARY_RUN_TAG
        from app.agent.nodes.tool_bus import WORKER_TOOL_SCOPES

        self.graph_id = graph_id
        self.root_run_id = root_run_id or str(uuid.uuid4())
        self._hidden_tags = frozenset({COMPACT_SUMMARY_RUN_TAG}) if hidden_tags is None else hidden_tags
        self._worker_tools = WORKER_TOOL_SCOPES if worker_tools is None else worker_tools
        self._workers: dict[str, Scope] = {}
        self._seq = itertools.count(1)

    def convert(self, event: Mapping[str, Any]) -> BusEvent | None:
        """转一条；不认识的 LC 事件返回 None。"""
        lc_kind = str(event.get("event") or "")
        name = str(event.get("name") or "")
        if lc_kind in (_LC_CHAIN_START, _LC_CHAIN_END):
            return self._chain(event, lc_kind, name)
        if lc_kind in _LC_MODEL:
            return self._model(event, _LC_MODEL[lc_kind], name)
        if lc_kind in _LC_TOOL:
            return self._tool(event, _LC_TOOL[lc_kind], name)
        if lc_kind == _LC_CUSTOM:
            return self._make(event, ebc.KIND_CUSTOM, name, _payload(event), leaf=None)
        return None

    def convert_all(self, events: Iterable[Mapping[str, Any]]) -> list[BusEvent]:
        return [bus for bus in (self.convert(event) for event in events) if bus is not None]

    async def stream(self, events: Iterable[Mapping[str, Any]]) -> AsyncIterator[BusEvent]:
        for bus in self.convert_all(events):
            yield bus

    # ------------------------------------------------------------------
    def _chain(self, event: Mapping[str, Any], lc_kind: str, name: str) -> BusEvent:
        run_id = str(event.get("run_id") or uuid.uuid4())
        metadata = _metadata(event)
        root = self.root_run_id
        started = lc_kind == _LC_CHAIN_START
        # 子代理子图里的节点事件也要挂到 worker 下，否则主流会把它们当成自己的节点发 node_* 帧。
        outer = (*self._graph_scope(), *self._worker_scopes(event))
        if name == GRAPH_RUN_NAME:
            kind = KIND_GRAPH_START if started else KIND_GRAPH_END
            run = RunEvent(seq=0, kind=kind, run_id=root, graph_id=self.graph_id)
            return self._wrap(event, run, outer, node="", step=0)
        kind = KIND_NODE_START if started else KIND_NODE_END
        step = _int(metadata.get(METADATA_STEP_KEY))
        run = RunEvent(
            seq=0, kind=kind, run_id=run_id, graph_id=self.graph_id, parent_run_id=root, node=name, step=step
        )
        scopes = (*outer, Scope(run_id=run_id, kind=ebc.SCOPE_NODE, name=name))
        return self._wrap(event, run, scopes, node=name, step=step)

    def _model(self, event: Mapping[str, Any], kind: str, name: str) -> BusEvent:
        payload = _payload(event)
        data: dict[str, Any]
        if kind == ebc.KIND_MODEL_START:
            data = {ebc.DATA_MODEL: name}
        elif kind == ebc.KIND_MODEL_DELTA:
            data = {ebc.DATA_CHUNK: payload.get("chunk")}
        else:
            data = {ebc.DATA_MESSAGE: payload.get("output")}
        hidden = any(tag in self._hidden_tags for tag in event.get("tags") or [])
        data |= {ebc.DATA_HIDDEN: True} if hidden else {}
        data.update(event.get("bus_data") or {})  # 没有 LC 对应物的标记（如续写的 data.continuation）
        run_id = str(event.get("run_id") or uuid.uuid4())
        leaf = Scope(run_id=run_id, kind=ebc.SCOPE_MODEL, name=name, hidden=hidden)
        return self._make(event, kind, name, data, leaf=leaf)

    def _tool(self, event: Mapping[str, Any], kind: str, name: str) -> BusEvent:
        from app.tools.tool_errors import describe_tool_error

        payload = _payload(event)
        # 没有的键不补：消费端的缺省值（``{}`` / ``""``）和改造前读 LC dict 时一致。
        data: dict[str, Any] = {ebc.DATA_METADATA: {}}
        if _LC_INPUT in payload:
            data[ebc.DATA_INPUT] = payload[_LC_INPUT]
        if kind == ebc.KIND_TOOL_END and _LC_OUTPUT in payload:
            data[ebc.DATA_OUTPUT] = payload[_LC_OUTPUT]
        elif kind == ebc.KIND_TOOL_ERROR:
            error = payload.get(_LC_ERROR, "")
            data[ebc.DATA_ERROR_TYPE] = type(error).__name__
            data[ebc.DATA_ERROR_MESSAGE] = describe_tool_error(error)
        run_id = str(event.get("run_id") or uuid.uuid4())
        leaf = Scope(run_id=run_id, kind=ebc.SCOPE_TOOL, name=name)
        bus = self._make(event, kind, name, data, leaf=leaf)
        worker_kind = self._worker_tools.get(name)
        if kind == ebc.KIND_TOOL_START and worker_kind is not None:
            worker_id = str(_metadata(event).get(ebc.META_WORKER_ID) or run_id)
            self._workers[run_id] = Scope(run_id=run_id, kind=worker_kind, name=name, worker_id=worker_id)
        return bus

    # ------------------------------------------------------------------
    def _graph_scope(self) -> tuple[Scope, ...]:
        return (Scope(run_id=self.root_run_id, kind=ebc.SCOPE_GRAPH, name=self.graph_id, graph_id=self.graph_id),)

    def _scopes(self, event: Mapping[str, Any], leaf: Scope | None) -> tuple[Scope, ...]:
        metadata = _metadata(event)
        scopes: list[Scope] = list(self._graph_scope())
        node = str(metadata.get(METADATA_NODE_KEY) or "")
        if node:
            scopes.append(Scope(run_id=f"node:{node}", kind=ebc.SCOPE_NODE, name=node))
        scopes.extend(self._worker_scopes(event))
        if leaf is not None:
            scopes.append(leaf)
        return tuple(scopes)

    def _worker_scopes(self, event: Mapping[str, Any]) -> list[Scope]:
        found: list[Scope] = []
        for parent in event.get("parent_ids") or []:
            worker = self._workers.get(str(parent))
            if worker is not None and worker not in found:
                found.append(worker)
        return found

    def _make(
        self, event: Mapping[str, Any], kind: str, name: str, data: Mapping[str, Any], *, leaf: Scope | None
    ) -> BusEvent:
        metadata = _metadata(event)
        scopes = self._scopes(event, leaf)
        run_id = leaf.run_id if leaf is not None else str(event.get("run_id") or scopes[-1].run_id)
        return BusEvent(
            kind=kind,
            run_id=run_id,
            name=name,
            seq=next(self._seq),
            parent_run_id=scopes[-2].run_id if leaf is not None and len(scopes) > 1 else scopes[-1].run_id,
            scopes=scopes,
            graph_id=self.graph_id,
            node=str(metadata.get(METADATA_NODE_KEY) or ""),
            step=_int(metadata.get(METADATA_STEP_KEY)),
            tool_call_id=str(metadata.get(ebc.META_TOOL_CALL_ID) or ""),
            data=dict(data),
            context=RunContext(request=dict(metadata)),
        )

    def _wrap(
        self, event: Mapping[str, Any], run: RunEvent, scopes: tuple[Scope, ...], *, node: str, step: int
    ) -> BusEvent:
        """执行器事件：kind 取 ``run.kind``，name 是节点名（根图是 graph_id）。"""
        return BusEvent(
            kind=run.kind,
            run_id=run.run_id,
            name=self.graph_id if run.kind in (KIND_GRAPH_START, KIND_GRAPH_END) else node,
            seq=next(self._seq),
            run=run,
            parent_run_id=scopes[-2].run_id if len(scopes) > 1 else None,
            scopes=scopes,
            graph_id=self.graph_id,
            node=node,
            step=step,
            context=RunContext(request=dict(_metadata(event))),
        )


class LcBridgeRun:
    """LC 事件流 → ``GraphRun``。根 run 锚定首个事件的 run_id（子图里事件都带 parent_ids），同改造前的子代理消费。"""

    def __init__(self, lc_events: AsyncIterator[Mapping[str, Any]], replay: LcEventReplay | None = None) -> None:
        self._lc_events = lc_events
        self._replay = replay or LcEventReplay()
        self.final_state: dict[str, Any] | None = None

    async def __aiter__(self) -> AsyncIterator[BusEvent]:
        anchored = False
        root_run_id: Any = None
        try:
            async for event in self._lc_events:
                if not anchored:
                    anchored, root_run_id = True, event.get("run_id")
                self._capture_final(event, root_run_id)
                bus = self._replay.convert(event)
                if bus is not None:
                    yield bus
        finally:
            aclose = getattr(self._lc_events, "aclose", None)
            if aclose is not None:
                await aclose()

    def _capture_final(self, event: Mapping[str, Any], root_run_id: Any) -> None:
        if event.get("event") != _LC_CHAIN_END:
            return
        if not (root_run_id is not None and event.get("run_id") == root_run_id) and event.get("parent_ids"):
            return
        output = _payload(event).get(_LC_OUTPUT)
        if isinstance(output, dict):
            self.final_state = output


class LcReplayMixin:
    """假图的基类：子类只写 ``astream_events``（产出 LC 事件 dict），消费端经 ``open_bus_run`` 拿 ``BusEvent``。"""

    def open_bus_run(self, graph_input: Any, *, config: Any = None) -> LcBridgeRun:
        astream_events = self.astream_events  # type: ignore[attr-defined]
        return LcBridgeRun(astream_events(graph_input, config=config, version=_LC_STREAM_VERSION))


class LcReplayGraph:
    """包住只会 ``astream_events`` 的现成对象（不方便改基类时用）；其余属性转给被包的图。"""

    def __init__(self, graph: Any, replay: LcEventReplay | None = None) -> None:
        self.graph = graph
        self._replay = replay

    def __getattr__(self, name: str) -> Any:
        return getattr(self.graph, name)

    def open_bus_run(self, graph_input: Any, *, config: Any = None) -> LcBridgeRun:
        events = self.graph.astream_events(graph_input, config=config, version=_LC_STREAM_VERSION)
        return LcBridgeRun(events, self._replay)


def _metadata(event: Mapping[str, Any]) -> Mapping[str, Any]:
    metadata = event.get("metadata")
    return metadata if isinstance(metadata, Mapping) else {}


def _payload(event: Mapping[str, Any]) -> Mapping[str, Any]:
    data = event.get("data")
    return data if isinstance(data, Mapping) else {}


def _int(value: Any) -> int:
    return value if isinstance(value, int) else 0


@contextmanager
def failing_bus(error: Exception | None = None) -> Iterator[None]:
    """模拟断流：出口一发就抛。

    业务代码走真实 ``dispatch``：非 strict 派发自己吞掉失败、调用方照常往下走（取代给旧派发函数打抛错替身）；
    strict 派发在没有出口时照样抛 ``NoEventTargetError``。
    """
    from app.agent.eventbus import dispatch as dispatch_module

    with patch.object(dispatch_module, "emit", side_effect=error or RuntimeError(_SINK_CLOSED)):
        yield
