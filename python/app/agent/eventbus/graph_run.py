"""一次图运行的消费口：``BusEvent`` 流 + 最终 state（阶段2 对齐稿 §6.1 I4、§7.3）。

消费端（主流 ``_react_event_stream``、子代理 ``consume_subagent_events``）只认 ``GraphRun`` 这一个形状：

- ``async for event in run``：按发出顺序交出 ``BusEvent``；
- ``run.final_state``：流正常耗尽后的最终 state；没跑完（取消 / 出错）时为 None。

两种图对象：

- ``AgentGraph``（生产）：一次运行一条总线。图在独立 task 里经 ``run_graph_on_bus`` 跑（``arun`` + ``BusTracer``），
  事件进总线，消费者从 ``bus.stream()`` 读；图跑完关总线，出错时消费者读完已入队的事件后抛出同一个异常。
  消费者停读（取消 / ``aclose``）时取消图的 task（同改造前 ``astream_events`` 关流即取消图）。
- 类上定义了 ``open_bus_run(graph_input, *, config)`` 的（测试的 ``LcReplayMixin`` / ``LcReplayGraph``）：直接用它。
  只看类属性，是为了不被 ``MagicMock`` 和转发属性的包装器误判。

嵌套运行（子代理 / 团队成员在父图的工具里跑子图）：子图事件只进自己的总线，custom 事件在**消费者读到它时**
再交父出口一份（先转交、后交给消费者）。不在派发点同步转交：消费者（``consume_subagent_events``）按序把
子树的模型分片翻成 ``worker_token`` 等帧，派发点同步转交会让 custom（如用量）抢在还没翻的分片前面。
改造前 LC 的每个回调都经 ``asyncio.gather`` 让出一次事件循环，消费者总能跟上，父流里的顺序就是子树的
派发顺序；按读到的顺序转交与之一致。
后台子代理跑在脱开本轮的 context / detached scope 里，没有父出口，自然不往父流送（同改造前不挂父流回调）。

``run_inline``：不开新总线、直接在当前出口上跑子图（fork 技能），返回最终 state。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Mapping
from typing import Any, Final, Protocol

from app.agent.eventbus.bus import EventBus, EventTarget
from app.agent.eventbus.constants import KIND_CUSTOM
from app.agent.eventbus.engine_bridge import run_graph_on_bus
from app.agent.eventbus.events import BusEvent
from app.agent.eventbus.run_context import RunContext, current_run_context, use_run_context
from app.agent.eventbus.scope import current_target, use_bus
from app.agent.runtime.compiled import AgentGraph
from app.agent.runtime.constants import (
    CONFIG_KEY_METADATA,
    CONFIG_KEY_RUN_ID,
    DEFAULT_RECURSION_LIMIT,
)

#: 图对象提供总线运行的方法名（测试替身）。
OPEN_BUS_RUN: Final = "open_bus_run"


class GraphRun(Protocol):
    final_state: dict[str, Any] | None

    def __aiter__(self) -> AsyncIterator[BusEvent]: ...


def _run_context(config: Mapping[str, Any]) -> RunContext:
    """本 run 的上下文：请求级键在外层 run 的基础上叠加 config 的 metadata（同 LC 合并继承的 config）。"""
    metadata = config.get(CONFIG_KEY_METADATA)
    own = dict(metadata) if isinstance(metadata, Mapping) else {}
    merged = {**current_run_context().request, **own}
    return RunContext.from_config({**config, CONFIG_KEY_METADATA: merged})


class _AgentGraphRun:
    def __init__(self, graph: AgentGraph, graph_input: Any, config: Mapping[str, Any]) -> None:
        self.final_state: dict[str, Any] | None = None
        self._graph = graph
        self._input = graph_input
        self._config = config

    async def _drive(self, bus: EventBus) -> None:
        error: BaseException | None = None
        try:
            with use_bus(bus):
                self.final_state = await run_inline(self._graph, self._input, config=self._config)
        except asyncio.CancelledError as exc:
            error = exc
            raise
        except BaseException as exc:  # noqa: BLE001 - 交给消费者在流末尾抛出
            error = exc
        finally:
            bus.close(error)

    async def __aiter__(self) -> AsyncIterator[BusEvent]:
        bus = EventBus()
        parent: EventTarget | None = current_target()
        task = asyncio.create_task(self._drive(bus))
        try:
            async for event in bus.stream():
                if parent is not None and event.kind == KIND_CUSTOM and not parent.closed:
                    parent.emit(event)
                yield event
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)


async def run_inline(graph: AgentGraph, graph_input: Any, *, config: Mapping[str, Any] | None) -> dict[str, Any]:
    """在当前出口上跑一遍图，返回最终 state。

    不开新总线：嵌套子图（fork 技能）的事件和外层同一条流，同改造前 ``ainvoke`` 继承外层 LC 回调的行为。
    ``config`` 只读线程、metadata、递归上限、run_id。
    """
    cfg = config or {}
    ctx = _run_context(cfg)
    run_id = cfg.get(CONFIG_KEY_RUN_ID)
    with use_run_context(ctx):
        return await run_graph_on_bus(
            graph,
            graph_input,
            recursion_limit=ctx.recursion_limit or DEFAULT_RECURSION_LIMIT,
            thread_id=ctx.thread_id or None,
            run_id=str(run_id) if run_id else None,
        )


def open_graph_run(graph: Any, graph_input: Any, *, config: Mapping[str, Any] | None) -> GraphRun:
    """取图的一次运行；不开始执行，第一次迭代时才开始。"""
    if callable(getattr(type(graph), OPEN_BUS_RUN, None)):
        return getattr(graph, OPEN_BUS_RUN)(graph_input, config=config)
    if isinstance(graph, AgentGraph):
        return _AgentGraphRun(graph, graph_input, config or {})
    raise TypeError(f"不支持的图对象：{type(graph).__name__}（只支持 AgentGraph 与测试替身）")
