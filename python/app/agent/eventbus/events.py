"""总线事件 ``se.bus_event/1`` 与 run 栈 ``Scope``（阶段2 对齐稿 §3）。

- 图事件原样套一个执行器的 ``RunEvent``（``se.run_event/1``，冻结，不改）放在 ``run``；
- 模型 / 工具 / custom 事件的专有字段放在 ``data``；
- ``scopes`` 是从根到当前的 run 栈，取代 LangChain 的 ``parent_ids``；
- ``context`` 是发出点所在 run 的 ``RunContext``（进程内引用，不复制）：消费端要的请求级 metadata
  （``subagent_worker_id`` 等）从这里取，取代 LC 事件的 ``metadata``。它有自己的 schema
  ``se.run_context/1``，``to_json`` 默认不展开（每个 delta 都带一份太重），``with_context=True`` 时展开。

进程内 ``data`` 允许放两类 Python 对象：消息 / 分片（``to_json`` 编码成 ``se.msg/1``）和最终 state；
其余必须是 JSON 值。``to_json`` 只含 dict / list / str / int / float / bool / null。
字段只增不改；改名或删字段必须升 schema。
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from typing import Any

from app.agent.eventbus.constants import DATA_METADATA, META_TOOL_CALL_ID, NODE_NONE, SCHEMA_BUS_EVENT, STEP_NONE
from app.agent.eventbus.run_context import RunContext
from app.agent.runtime.events import RunEvent


@dataclass(frozen=True, slots=True)
class Scope:
    """run 栈上的一层。``graph_id`` 只有 graph scope 带；``worker_id`` 只有 subagent / team_member 带。"""

    run_id: str
    kind: str
    name: str
    graph_id: str = ""
    worker_id: str = ""
    detached: bool = False
    hidden: bool = False

    def to_json(self) -> dict[str, Any]:
        out: dict[str, Any] = {"run_id": self.run_id, "kind": self.kind, "name": self.name}
        if self.graph_id:
            out["graph_id"] = self.graph_id
        if self.worker_id:
            out["worker_id"] = self.worker_id
        if self.detached:
            out["detached"] = True
        if self.hidden:
            out["hidden"] = True
        return out


@dataclass(frozen=True, slots=True)
class BusEvent:
    """一条总线事件。``seq`` 由总线在 ``emit`` 时盖章（构造时填 0）。"""

    kind: str
    run_id: str
    name: str = ""
    seq: int = 0
    run: RunEvent | None = None
    parent_run_id: str | None = None
    scopes: tuple[Scope, ...] = ()
    graph_id: str = ""
    node: str = NODE_NONE
    step: int = STEP_NONE
    tool_call_id: str = ""
    data: Mapping[str, Any] = field(default_factory=dict)
    context: RunContext | None = None

    def stamped(self, seq: int) -> BusEvent:
        return replace(self, seq=seq)

    def merged_metadata(self) -> dict[str, Any]:
        """等价于 LC 事件的 ``metadata``：run 的请求级键 ← 本次调用的 metadata ← 继承来的 tool_call_id。"""
        out: dict[str, Any] = dict(self.context.request) if self.context is not None else {}
        own = self.data.get(DATA_METADATA)
        if isinstance(own, Mapping):
            out.update(own)
        if self.tool_call_id:
            out.setdefault(META_TOOL_CALL_ID, self.tool_call_id)
        return out

    def in_scope(self, kinds: frozenset[str]) -> Scope | None:
        """最内层属于 ``kinds`` 的 scope；没有返回 None。"""
        for scope in reversed(self.scopes):
            if scope.kind in kinds:
                return scope
        return None

    def to_json(self, *, with_context: bool = False) -> dict[str, Any]:
        """固定键序。``data`` 里的消息编码为 ``se.msg/1``，其余值原样（调用方保证是 JSON 值）。"""
        out: dict[str, Any] = {
            "schema": SCHEMA_BUS_EVENT,
            "seq": self.seq,
            "kind": self.kind,
            "run": self.run.to_json() if self.run is not None else None,
            "run_id": self.run_id,
            "parent_run_id": self.parent_run_id,
            "scopes": [scope.to_json() for scope in self.scopes],
            "graph_id": self.graph_id,
            "node": self.node,
            "step": self.step,
            "name": self.name,
            "tool_call_id": self.tool_call_id,
            "data": _encode(self.data),
        }
        if with_context:
            out["context"] = self.context.to_json() if self.context is not None else None
        return out


def _encode(value: Any) -> Any:
    # 消息类型只在这里懒识别：阶段3 换成自有消息类型后改这一处（看 ``type`` + ``model_dump``）。
    if isinstance(value, Mapping):
        return {str(key): _encode(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [_encode(item) for item in value]
    if _is_message(value):
        from app.agent.runtime.message_codec import encode_message

        return encode_message(value)
    return value


def _is_message(value: Any) -> bool:
    return hasattr(value, "model_dump") and isinstance(getattr(value, "type", None), str)
