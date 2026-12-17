"""节点协程里的「当前节点」（阶段2 接口 I3）。

engine 在每一步调节点函数和路由函数之前设置 ``current_node_frame``，这一步结束（含异常、取消）后复原。
LC 适配层在节点 task 起来时复制当前 context，所以节点函数、它起的模型调用和工具、``dispatch`` 都能读到；
嵌套的子图（fork、子代理）各自设自己的帧，退出时复原成外层的帧。

只用标准库，不 import ``langchain_core``；阶段2 的事件总线据此给模型、工具、custom 事件带上所属节点。
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Final

_VAR_NAME: Final = "se_runtime_node_frame"


@dataclass(frozen=True, slots=True)
class NodeFrame:
    root_run_id: str
    node_run_id: str
    node: str
    step: int
    graph_id: str
    thread_id: str | None


current_node_frame: ContextVar[NodeFrame | None] = ContextVar(_VAR_NAME, default=None)


@contextmanager
def entered_node(frame: NodeFrame) -> Iterator[NodeFrame]:
    token = current_node_frame.set(frame)
    try:
        yield frame
    finally:
        current_node_frame.reset(token)
