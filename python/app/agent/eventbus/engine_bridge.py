"""执行器与总线的接口（阶段2 对齐稿 §6.1 I2、B1、B2）。

- ``bus_sink``：接 ``RunEventSink``。引擎交出来的 ``RunEvent`` 原样放进 ``BusEvent.run``，补上 ``scopes``
  后同步交给当前出口；sink 里不 await 别的东西（顺序即执行顺序）。
- ``BusTracer``：接 ``RunTracer``。节点和路由经 ``engine.run_isolated`` 在复制 context 的 task 里跑（B2：节点里设的
  ContextVar 不漏到后面的节点，同 langgraph）；签名带 ``config`` 的节点注入 ``RunContext.to_config()`` 生成的
  纯 dict（B1；0.4.6 定 B 后是长期能力，所有生产路径都必须经 ``run_graph_on_bus`` 挂上本 tracer，0.4.7 删）。
- ``run_graph_on_bus``：主流 / 子代理 / 成员 / fork 的统一驱动入口。

"""

from __future__ import annotations

import inspect
from collections.abc import Callable
from typing import Any, Final

from app.agent.eventbus.constants import SCOPE_GRAPH, SCOPE_NODE
from app.agent.eventbus.events import BusEvent, Scope
from app.agent.eventbus.run_context import current_run_context, use_run_context
from app.agent.eventbus.scope import current_position, deliver, run_scope
from app.agent.runtime.compiled import AgentGraph
from app.agent.runtime.constants import METADATA_NODE_KEY, METADATA_STEP_KEY
from app.agent.runtime.engine import NodeCall, NodeScope, new_run_id, run_isolated
from app.agent.runtime.events import KIND_NODE_END, KIND_NODE_START, RunEvent, RunEventSink

_CONFIG_PARAM: Final = "config"
_INJECTABLE_KINDS: Final = (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
_NODE_KINDS: Final = frozenset({KIND_NODE_START, KIND_NODE_END})


# ---------------------------------------------------------------------------
# RunEvent → BusEvent
# ---------------------------------------------------------------------------
def to_bus_event(run: RunEvent) -> BusEvent:
    """在当前位置（引擎发节点事件时还没进节点帧，当前帧是外层图的）套一层。"""
    position = current_position()
    is_node = run.kind in _NODE_KINDS
    root_run_id = (run.parent_run_id or run.run_id) if is_node else run.run_id
    scopes = position.scopes
    if all(scope.run_id != root_run_id for scope in scopes):  # run_graph_on_bus 已压了图 scope
        graph = Scope(run_id=root_run_id, kind=SCOPE_GRAPH, name=run.graph_id, graph_id=run.graph_id)
        scopes = (*scopes, graph)
    if is_node:
        scopes = (*scopes, Scope(run_id=run.run_id, kind=SCOPE_NODE, name=run.node or ""))
    parent = scopes[-2].run_id if len(scopes) > 1 else None
    return BusEvent(
        kind=run.kind,
        run_id=run.run_id,
        name=(run.node or "") if is_node else run.graph_id,
        run=run,
        parent_run_id=parent,
        scopes=scopes,
        graph_id=run.graph_id,
        node=run.node or "",
        step=run.step or 0,
        tool_call_id=position.tool_call_id,
        context=current_run_context(),
    )


def bus_sink(downstream: RunEventSink | None = None) -> RunEventSink:
    """引擎的 ``event_sink``：同步交给当前出口，再交给 ``downstream``（测试 / 录制用）。"""

    async def sink(run: RunEvent) -> None:
        deliver(to_bus_event(run))
        if downstream is not None:
            await downstream(run)

    return sink


# ---------------------------------------------------------------------------
# 节点执行（B1 / B2）
# ---------------------------------------------------------------------------
def accepts_config(fn: Callable[..., Any]) -> bool:
    """签名里有名为 ``config`` 的参数就注入（同 langgraph 对节点 ``config`` 参数的规则）。"""
    try:
        param = inspect.signature(fn).parameters.get(_CONFIG_PARAM)
    except (TypeError, ValueError):
        return False
    return param is not None and param.kind in _INJECTABLE_KINDS


class _BusScope:
    def __init__(self, call: NodeCall) -> None:
        self._call = call

    async def run_node(self, fn: Callable[..., Any], state: dict[str, Any]) -> Any:
        kwargs: dict[str, Any] = {}
        if accepts_config(fn):
            extra = {METADATA_NODE_KEY: self._call.node, METADATA_STEP_KEY: self._call.step}
            kwargs[_CONFIG_PARAM] = current_run_context().to_config(extra)
        return await run_isolated(fn, state, **kwargs)

    async def run_router(self, name: str, router: Callable[..., Any], value: dict[str, Any]) -> Any:
        return await run_isolated(router, value)

    async def close(self, output: Any, error: BaseException | None) -> None:
        return None


class BusTracer:
    async def open_node(self, call: NodeCall) -> NodeScope:
        return _BusScope(call)


# ---------------------------------------------------------------------------
# 驱动入口
# ---------------------------------------------------------------------------
async def run_graph_on_bus(
    graph: AgentGraph,
    graph_input: Any,
    *,
    recursion_limit: int,
    thread_id: str | None = None,
    run_id: str | None = None,
    downstream: RunEventSink | None = None,
) -> dict[str, Any]:
    """跑一遍图，事件进当前出口，返回最终 state。``RunContext`` 带上本 run 的 id、图、递归上限。

    调用方负责先 ``use_bus`` / ``run_scope`` / ``use_run_context`` 建好外层；这里只派生本 run 的字段。
    图这一层也压栈：``NodeFrame`` 不记外层帧，嵌套子图要靠这层的锚点把自己挂到外层节点下。
    经 ``AgentGraph.arun`` 跑（对齐稿 §6.1 I4）；``event_sink`` 给了就替换构造时的，故构造时的 sink 在总线上不生效。
    """
    program = graph.program
    root_run_id = run_id or new_run_id()
    base = current_run_context()
    ctx = base.child(
        run_id=root_run_id,
        graph_id=program.spec.graph_id,
        thread_id=thread_id or base.thread_id,
        recursion_limit=recursion_limit,
    )
    graph_id = program.spec.graph_id
    with use_run_context(ctx), run_scope(SCOPE_GRAPH, graph_id, run_id=root_run_id, graph_id=graph_id):
        return await graph.arun(
            graph_input,
            run_id=root_run_id,
            recursion_limit=recursion_limit,
            thread_id=ctx.thread_id or None,
            tracer=BusTracer(),
            event_sink=bus_sink(downstream),
        )
