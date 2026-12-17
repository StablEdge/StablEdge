"""差分的记录器与统一归一化（对齐稿 §7.2）。

归一化只抹掉两类天然随机的值，其余原样保留：

- **uuid**（含嵌在字符串里的，如 ``lc_run--<uuid>``、``tool_call_id``；也含 ``uuid4().hex`` 的 32 位十六进制形式，
  如 ``question_id``）：按首次出现的顺序换成 ``<uuid-N>``。
  同一份记录里同一个 uuid 总是同一个占位，所以「是否存在」「是否稳定」「是否在别处被引用」都还在比；
- **时间类字段**（``VOLATILE_KEYS``）：值换成 ``<volatile>``，键本身保留。

一个 ``Normalizer`` 贯穿一次运行的各项记录（wire → SSE → state → extra），跨项引用同一 uuid 也能对上。

**分道**（场景开 ``lanes``）：后台子代理 / 并行成员的帧与主流交错的先后取决于调度，不是引擎语义，按帧的
``worker_id`` 分道、道内保序；分道后再按道名顺序归一化，uuid 占位的编号也不再随交错变。
"""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator, Iterable, Mapping
from typing import Any, Final

from app.agent.eventbus.events import BusEvent
from app.agent.eventbus.graph_run import GraphRun, open_graph_run

#: 带横线的 uuid，或独立的 32 位十六进制（``uuid4().hex``；64 位的 sha256 指纹中间没有词边界，不会被切开）。
UUID_RE: Final = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|\b[0-9a-f]{32}\b"
)
UUID_PLACEHOLDER: Final = "<uuid-{}>"
VOLATILE_PLACEHOLDER: Final = "<volatile>"
#: 时间戳 / 耗时一类字段（SSE 帧、usage、事件 data 里都可能有）。首轮桌面跑出来如有遗漏，在这里补键名。
VOLATILE_KEYS: Final = frozenset(
    {
        "ts",
        "timestamp",
        "created_at",
        "updated_at",
        "started_at",
        "finished_at",
        "elapsed_ms",
        "duration_ms",
        "latency_ms",
        "ttft_ms",
        # 兜底模型的主模型回试时间（``time.time()`` 推算）。
        "failover_recheck_at",
        # 上下文周期起点（``context_cycle.start_cycle``，进 state 的 ``context_cycle``）。批 1 的 25 个「两遍不一致」
        # 只差在 state，且都是开过上下文周期的场景，按此判断是漏了这个键。
        "started_at_ms",
        # 审批卡签发时间、断网恢复时间、技能最近使用时间（同为墙钟）。
        "issued_at_ms",
        "restored_at",
        "last_used_at",
        # 团队这一轮的起点（``team.contracts``，预算从这里起算，不进提示词；批 1 r4 的 s15 / s24）。
        "round_started_at",
    }
)
SSE_PREFIX: Final = "data: "
MAIN_LANE: Final = "main"
WORKER_ID_KEY: Final = "worker_id"
_WORKER_LANE: Final = "worker:{}"


class Normalizer:
    def __init__(self) -> None:
        self._uuids: dict[str, str] = {}

    def _uuid(self, match: re.Match[str]) -> str:
        raw = match.group(0).lower()
        return self._uuids.setdefault(raw, UUID_PLACEHOLDER.format(len(self._uuids) + 1))

    def text(self, value: str) -> str:
        return UUID_RE.sub(self._uuid, value)

    def value(self, value: Any) -> Any:
        if isinstance(value, str):
            return self.text(value)
        if isinstance(value, Mapping):
            return {
                self.text(str(key)): VOLATILE_PLACEHOLDER if key in VOLATILE_KEYS else self.value(item)
                for key, item in value.items()
            }
        if isinstance(value, (list, tuple)):
            return [self.value(item) for item in value]
        return value


def jsonable(value: Any) -> Any:
    """转成可 JSON 化的形状：消息走 ``se.msg/1``，其余不认识的对象记类型名（只比形状，不比内存地址）。"""
    from app.agent.runtime.message_codec import encode_message
    from app.primitives.messages import BaseMessage

    if isinstance(value, BaseMessage):
        return encode_message(value)
    if isinstance(value, Mapping):
        return {str(key): jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        items = [jsonable(item) for item in value]
        return sorted(items, key=json.dumps) if isinstance(value, (set, frozenset)) else items
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    return f"<{type(value).__name__}>"


def _parse_frame(frame: str) -> Any:
    return json.loads(frame[len(SSE_PREFIX) :].strip()) if frame.startswith(SSE_PREFIX) else frame


def parse_sse(frames: list[str], normalizer: Normalizer) -> list[Any]:
    """SSE 帧解析成 dict 后归一化。非 ``data:`` 帧原样保留为字符串（也参与比较）。"""
    return [normalizer.value(_parse_frame(frame)) for frame in frames]


def split_lanes(rows: Iterable[tuple[str, Any]]) -> dict[str, list[Any]]:
    """（道名, 项）按道分组，道内保持原序，道按名字排序。"""
    lanes: dict[str, list[Any]] = {}
    for lane, item in rows:
        lanes.setdefault(lane, []).append(item)
    return dict(sorted(lanes.items()))


def sse_lane(frame: Any) -> str:
    worker = frame.get(WORKER_ID_KEY) if isinstance(frame, Mapping) else None
    return _WORKER_LANE.format(worker) if worker else MAIN_LANE


def parse_sse_lanes(frames: list[str], normalizer: Normalizer) -> dict[str, list[Any]]:
    """同 ``parse_sse``，但按道分组（见模块说明）。"""
    parsed = [_parse_frame(frame) for frame in frames]
    lanes = split_lanes((sse_lane(item), item) for item in parsed)
    return {normalizer.text(lane): [normalizer.value(item) for item in items] for lane, items in lanes.items()}


class _RecordedRun:
    """转发一次图运行的 ``BusEvent``；流耗尽后把最终 state 交给 ``RecordingGraph``。"""

    def __init__(self, owner: RecordingGraph, inner: GraphRun) -> None:
        self._owner = owner
        self._inner = inner

    @property
    def final_state(self) -> dict[str, Any] | None:
        return self._inner.final_state

    async def __aiter__(self) -> AsyncIterator[BusEvent]:
        events = aiter(self._inner)
        # 消费方关掉本生成器时同步关掉内层（内层关流即取消图），取消语义与不包时一致。
        try:
            async for event in events:
                yield event
        finally:
            if (close := getattr(events, "aclose", None)) is not None:
                await close()
        self._owner.final_state = self._inner.final_state


class RecordingGraph:
    """包住编好的图：消费端经 ``open_graph_run`` 拿到同一份事件流，这里只记最终 state（流被取消 / 出错时为 None）。"""

    def __init__(self, graph: Any) -> None:
        self._graph = graph
        self.final_state: Any = None

    def __getattr__(self, name: str) -> Any:
        return getattr(self._graph, name)

    def open_bus_run(self, graph_input: Any, *, config: Mapping[str, Any] | None = None) -> GraphRun:
        return _RecordedRun(self, open_graph_run(self._graph, graph_input, config=config))
