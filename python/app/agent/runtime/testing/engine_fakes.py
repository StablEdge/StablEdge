"""engine 单测共用的小图与记录型 tracer（只在测试里用）。"""

from __future__ import annotations

import inspect
import itertools
from collections.abc import Callable
from typing import Annotated, Any, TypedDict

from app.agent.runtime.constants import END, START
from app.agent.runtime.engine import NodeCall
from app.agent.runtime.reducers import add_messages


class CountState(TypedDict, total=False):
    messages: Annotated[list[Any], add_messages]
    count: int
    trail: list[str]


def bump(name: str) -> Callable[[dict[str, Any]], Any]:
    """计数加一、记下节点名，再多返回一个没声明的键（验证执行器丢弃它）。"""

    async def node(state: dict[str, Any]) -> dict[str, Any]:
        return {"count": state.get("count", 0) + 1, "trail": [*state.get("trail", []), name], "undeclared": name}

    node.__name__ = name
    return node


def wire_linear(builder: Any, size: int) -> Any:
    """在 ``AgentGraphBuilder`` 上接 START → n0 → … → n{size-1} → END。"""
    names = [f"n{i}" for i in range(size)]
    for name in names:
        builder.add_node(name, bump(name))
    builder.add_edge(START, names[0])
    for source, target in itertools.pairwise(names):
        builder.add_edge(source, target)
    builder.add_edge(names[-1], END)
    return builder


def sequential_ids() -> Callable[[], str]:
    counter = itertools.count()
    return lambda: f"id{next(counter)}"


async def _maybe_await(value: Any) -> Any:
    return await value if inspect.isawaitable(value) else value


class _RecordingScope:
    def __init__(self, log: list[tuple[Any, ...]], node: str) -> None:
        self._log = log
        self._node = node

    async def run_node(self, fn: Any, state: dict[str, Any]) -> Any:
        self._log.append(("node", self._node))
        return await _maybe_await(fn(state))

    async def run_router(self, name: str, router: Any, value: dict[str, Any]) -> Any:
        self._log.append(("router", self._node, name))
        return await _maybe_await(router(value))

    async def close(self, output: Any, error: BaseException | None) -> None:
        self._log.append(("close", self._node, type(error).__name__ if error else None))


class RecordingTracer:
    """按顺序记下 open / node / router / close，``calls`` 留着每次 open 的 ``NodeCall``。"""

    def __init__(self) -> None:
        self.log: list[tuple[Any, ...]] = []
        self.calls: list[NodeCall] = []

    async def open_node(self, call: NodeCall) -> _RecordingScope:
        self.calls.append(call)
        self.log.append(("open", call.node, call.step))
        return _RecordingScope(self.log, call.node)
