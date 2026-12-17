"""Engine core：串行图主循环（对齐稿 §3.4、§4.3；语义对照 langgraph 1.2.16 ``pregel/_loop.py``）。

本文件不 import ``langchain_core``，不碰 config：节点 config 由事件总线的 ``BusTracer``
通过 ``RunTracer`` 注入。唯一碰的 contextvar 是 runtime 自己的
``node_frame.current_node_frame``（每步设、步末复原）。
没有 tracer 时节点函数以 ``fn(state)`` 调用，便于单测和以后迁 Rust；
但节点和路由同样在复制出来的 context 里以子 task 运行（B2），节点里写的 contextvar 不漏到后续节点和调用方。

一次运行的步骤（与 LangGraph 的超步一一对应，串行图里一个超步就是一个节点）：

- 第 0 步是 ``START``：把输入按声明键写进 state（B7/B8），再按 ``START`` 的出边路由；
- 之后每步先判 ``step > recursion_limit``（B9），再判是否到 ``END``——所以第 ``limit`` 个节点跑完后
  即使下一站是 ``END`` 也会报递归超限，与 LangGraph ``tick()`` 的判断顺序相同；
- 每步：开节点 scope → 调节点函数 → 过滤并归约更新 → 在同一个 scope 里调路由函数 → 关 scope。
  路由函数的输入是 ``{**节点原始返回, **新 state}``（同 ``BranchSpec._aroute``）；
- 任何异常（含 ``CancelledError``）先关 scope、发 ``graph_error``，再原样重抛（B10）。
"""

from __future__ import annotations

import asyncio
import contextvars
import inspect
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Final, Protocol

from app.agent.runtime.constants import END, START
from app.agent.runtime.errors import AgentGraphRecursionError, AgentGraphUpdateError
from app.agent.runtime.events import (
    ERROR_KIND_CANCELLED,
    ERROR_KIND_EXCEPTION,
    ERROR_KIND_RECURSION,
    KIND_GRAPH_END,
    KIND_GRAPH_ERROR,
    KIND_GRAPH_START,
    KIND_NODE_END,
    KIND_NODE_START,
    ErrorKind,
    RunEvent,
    RunEventSink,
)
from app.agent.runtime.node_frame import NodeFrame, entered_node
from app.agent.runtime.schema import StateSchema
from app.agent.runtime.spec import GraphSpec

#: 节点函数：``(state) -> 更新 dict | None``，可同步可异步；LC 适配层会按签名额外注入 ``config``。
NodeFn = Callable[..., Any]
#: 路由函数：``(state) -> 路由键``。
RouterFn = Callable[..., Any]
#: 某一步写了声明键后交出的 state 快照（同 langgraph ``stream_mode="values"``，含 START 步）。
ValuesSink = Callable[[dict[str, Any]], None]

#: ``START`` 所在的步号；第一个真实节点是第 1 步。
START_STEP: Final = 0
#: 递归上限的下限（同 langgraph ``Pregel.astream`` 的入参检查）。
MIN_RECURSION_LIMIT: Final = 1


@dataclass(frozen=True, slots=True)
class GraphProgram:
    """编译产物：纯数据的 spec + 函数表。``routers`` 的键是条件边的源（含 ``START``）。"""

    spec: GraphSpec
    schema: StateSchema
    nodes: Mapping[str, NodeFn]
    routers: Mapping[str, RouterFn]

    @property
    def node_names(self) -> tuple[str, ...]:
        return self.spec.nodes


@dataclass(frozen=True, slots=True)
class NodeCall:
    """一次节点执行的上下文。``node`` 为 ``START`` 时 ``state`` 是原始输入。"""

    node: str
    step: int
    run_id: str
    parent_run_id: str
    graph_id: str
    state: Mapping[str, Any]


class NodeScope(Protocol):
    async def run_node(self, fn: NodeFn, state: dict[str, Any]) -> Any: ...

    async def run_router(self, name: str, router: RouterFn, value: dict[str, Any]) -> Any: ...

    async def close(self, output: Any, error: BaseException | None) -> None: ...


class RunTracer(Protocol):
    async def open_node(self, call: NodeCall) -> NodeScope: ...


async def _call(fn: Callable[..., Any], arg: Any, kwargs: dict[str, Any]) -> Any:
    result = fn(arg, **kwargs)
    if inspect.isawaitable(result):
        result = await result
    return result


async def run_isolated(fn: Callable[..., Any], arg: Any, **kwargs: Any) -> Any:
    """B2：在复制出来的 context 里以子 task 跑 ``fn(arg, **kwargs)``（同 LangGraph 的 copy_context + create_task）。

    外层被取消时 ``await`` 会把取消传进子 task，节点里的 finally 照常执行（B10）。自定义 tracer 也直接用它
    （事件总线的 ``BusTracer`` 经 ``kwargs`` 给签名带 ``config`` 的节点注入 config）。
    """
    return await asyncio.create_task(_call(fn, arg, kwargs), context=contextvars.copy_context())


class _PlainScope:
    async def run_node(self, fn: NodeFn, state: dict[str, Any]) -> Any:
        return await run_isolated(fn, state)

    async def run_router(self, name: str, router: RouterFn, value: dict[str, Any]) -> Any:
        return await run_isolated(router, value)

    async def close(self, output: Any, error: BaseException | None) -> None:
        return None


class _PlainTracer:
    async def open_node(self, call: NodeCall) -> NodeScope:
        return _PlainScope()


def new_run_id() -> str:
    return str(uuid.uuid4())


def error_kind_of(exc: BaseException) -> ErrorKind:
    if isinstance(exc, RecursionError):
        return ERROR_KIND_RECURSION
    if isinstance(exc, asyncio.CancelledError):
        return ERROR_KIND_CANCELLED
    return ERROR_KIND_EXCEPTION


class _GraphRun:
    def __init__(
        self,
        program: GraphProgram,
        *,
        run_id: str,
        recursion_limit: int,
        thread_id: str | None,
        tracer: RunTracer,
        event_sink: RunEventSink | None,
        run_id_factory: Callable[[], str],
        values_sink: ValuesSink | None,
    ) -> None:
        self._program = program
        self._graph_id = program.spec.graph_id
        self._run_id = run_id
        self._limit = recursion_limit
        self._thread_id = thread_id
        self._tracer = tracer
        self._sink = event_sink
        self._new_id = run_id_factory
        self._values = values_sink
        self._seq = 0
        self._node: str | None = None
        self._step = START_STEP

    async def _emit(self, kind: Any, **fields: Any) -> None:
        if self._sink is None:
            return
        self._seq += 1
        fields.setdefault("run_id", self._run_id)
        await self._sink(RunEvent(seq=self._seq, kind=kind, graph_id=self._graph_id, **fields))

    async def execute(self, graph_input: Any) -> dict[str, Any]:
        await self._emit(KIND_GRAPH_START, thread_id=self._thread_id, input_keys=_input_keys(graph_input))
        try:
            state, nxt = await self._step_once(START, self._program.schema.initial_state(), graph_input)
            while True:
                self._step += 1
                self._node = None if nxt == END else nxt
                if self._step > self._limit:
                    raise AgentGraphRecursionError(self._limit, node=self._node)
                if nxt == END:
                    break
                state, nxt = await self._step_once(nxt, state, None)
        except BaseException as exc:
            await self._emit(KIND_GRAPH_ERROR, node=self._node, step=self._step, error_kind=error_kind_of(exc))
            raise
        await self._emit(KIND_GRAPH_END, steps=self._step - 1)
        return state

    async def _step_once(self, node: str, state: dict[str, Any], graph_input: Any) -> tuple[dict[str, Any], str]:
        self._node = node
        node_run_id = self._new_id()
        node_input = graph_input if node == START else dict(state)
        if node == START and graph_input is None:
            raise AgentGraphUpdateError.empty_input(START)
        await self._emit(KIND_NODE_START, run_id=node_run_id, parent_run_id=self._run_id, node=node, step=self._step)
        call = NodeCall(node, self._step, node_run_id, self._run_id, self._graph_id, node_input)
        scope = await self._tracer.open_node(call)
        frame = NodeFrame(self._run_id, node_run_id, node, self._step, self._graph_id, self._thread_id)
        try:
            with entered_node(frame):
                output = graph_input if node == START else await scope.run_node(self._program.nodes[node], node_input)
                updates = self._program.schema.updates_from(output)
                new_state = self._program.schema.apply(state, updates)
                nxt = await self._route(scope, node, output, new_state)
        except BaseException as exc:
            await scope.close(None, exc)
            raise
        await scope.close(output, None)
        if updates and self._values is not None:
            self._values(dict(new_state))
        await self._emit(
            KIND_NODE_END,
            run_id=node_run_id,
            parent_run_id=self._run_id,
            node=node,
            step=self._step,
            update_keys=tuple(key for key, _ in updates),
        )
        return new_state, nxt

    async def _route(self, scope: NodeScope, source: str, output: Any, state: dict[str, Any]) -> str:
        edge = self._program.spec.edge_from(source)
        if not edge.conditional:
            return edge.target  # type: ignore[return-value]  # 普通边必有 target（spec.validate 保证）
        value = {**output, **state} if isinstance(output, dict) else dict(state)
        key = await scope.run_router(edge.router or "", self._program.routers[source], value)
        return edge.resolve(key)


def _input_keys(graph_input: Any) -> tuple[str, ...]:
    return tuple(str(key) for key in graph_input) if isinstance(graph_input, dict) else ()


async def run_graph(
    program: GraphProgram,
    graph_input: Any,
    *,
    run_id: str,
    recursion_limit: int,
    thread_id: str | None = None,
    tracer: RunTracer | None = None,
    event_sink: RunEventSink | None = None,
    run_id_factory: Callable[[], str] = new_run_id,
    values_sink: ValuesSink | None = None,
) -> dict[str, Any]:
    """跑一遍图，返回最终 state（新 dict）。异常原样上抛；``CancelledError`` 绝不吞。"""
    check_recursion_limit(recursion_limit)
    run = _GraphRun(
        program,
        run_id=run_id,
        recursion_limit=recursion_limit,
        thread_id=thread_id,
        tracer=tracer or _PlainTracer(),
        event_sink=event_sink,
        run_id_factory=run_id_factory,
        values_sink=values_sink,
    )
    return await run.execute(graph_input)


def check_recursion_limit(recursion_limit: int) -> None:
    """入参检查（同 langgraph：在根 run 开始之前报）。"""
    if recursion_limit < MIN_RECURSION_LIMIT:
        raise ValueError("recursion_limit must be at least 1")
