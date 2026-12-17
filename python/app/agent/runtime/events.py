"""执行器事件 ``se.run_event/1``（纯 JSON，为迁 Rust 预留）。

对齐稿 §4.3、§11.2。Engine core 只产出这几种事件，经 ``event_sink`` 交出去：

- 事件总线（``eventbus.engine_bridge.bus_sink``）从 ``event_sink`` 接，不经过 LangChain；
- 以后 Rust 执行器发同样形状的 JSON。

**接口冻结**：字段增删、kind 取值变化都要先找阶段1 会话，并把 schema 升到 ``/2``。
模型流、工具事件、custom event 不在这里，由阶段2 定新通道。
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Final, Literal

from app.agent.runtime.constants import SCHEMA_RUN_EVENT

RunEventKind = Literal[
    "graph_start",
    "node_start",
    "node_end",
    "graph_end",
    "graph_error",
    # 预留，本次不发：工具在节点内等待人工答复时挂起 / 恢复（对齐稿 §6.1）。
    "node_suspended",
    "node_resumed",
]

KIND_GRAPH_START: Final = "graph_start"
KIND_NODE_START: Final = "node_start"
KIND_NODE_END: Final = "node_end"
KIND_GRAPH_END: Final = "graph_end"
KIND_GRAPH_ERROR: Final = "graph_error"
KIND_NODE_SUSPENDED: Final = "node_suspended"
KIND_NODE_RESUMED: Final = "node_resumed"

ErrorKind = Literal["cancelled", "recursion", "exception"]

ERROR_KIND_CANCELLED: Final = "cancelled"
ERROR_KIND_RECURSION: Final = "recursion"
ERROR_KIND_EXCEPTION: Final = "exception"


@dataclass(frozen=True, slots=True)
class RunEvent:
    """一条执行器事件。``to_json()`` 只含 JSON 基本类型。

    各 kind 用到的字段：

    =============== =====================================================
    graph_start     run_id, graph_id, thread_id, input_keys
    node_start      run_id, parent_run_id, node, step
    node_end        run_id, parent_run_id, node, step, update_keys
    graph_end       run_id, steps
    graph_error     run_id, node, step, error_kind
    =============== =====================================================

    节点事件的 ``run_id`` 是节点 run 自己的 id，``parent_run_id`` 是根 run 的 id。
    """

    seq: int
    kind: RunEventKind
    run_id: str
    graph_id: str
    parent_run_id: str | None = None
    thread_id: str | None = None
    node: str | None = None
    step: int | None = None
    steps: int | None = None
    input_keys: tuple[str, ...] = field(default_factory=tuple)
    update_keys: tuple[str, ...] = field(default_factory=tuple)
    error_kind: ErrorKind | None = None

    def to_json(self) -> dict[str, Any]:
        """固定键序；值为 ``None`` 或空元组的可选字段省略。"""
        out: dict[str, Any] = {
            "schema": SCHEMA_RUN_EVENT,
            "seq": self.seq,
            "kind": self.kind,
            "run_id": self.run_id,
            "graph_id": self.graph_id,
        }
        optional: tuple[tuple[str, Any], ...] = (
            ("parent_run_id", self.parent_run_id),
            ("thread_id", self.thread_id),
            ("node", self.node),
            ("step", self.step),
            ("steps", self.steps),
            ("input_keys", list(self.input_keys) if self.input_keys else None),
            ("update_keys", list(self.update_keys) if self.update_keys else None),
            ("error_kind", self.error_kind),
        )
        for key, value in optional:
            if value is not None:
                out[key] = value
        return out


#: 事件出口。执行器按 ``seq`` 递增顺序逐条 await；sink 抛异常视同节点异常。
RunEventSink = Callable[[RunEvent], Awaitable[None]]
