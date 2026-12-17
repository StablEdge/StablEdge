"""轮中送达的补写账本：本条流已注入的送达，在流收尾时整份交还给前端对账。

``midround_delivery_applied`` 帧只外发一次：帧没发出去、宿主→前端途中丢了、或流断在帧之前，
模型这一轮已经看到了送达，界面与下一轮历史里却没有它。这里按 ``(thread_id, stream_id)``
记下每条已注入的送达（结构同帧，见 ``protocol/agent-v1/midround-delivery.schema.json``），
三个出口都带同一份清单（``MidRoundDeliveryLedger``）：

- done / error 收尾帧的 ``midround_deliveries`` 字段（``stream_terminal_payload``）；
- 宿主在断流 / 用户停止后合成收尾帧前，经 ``POST /api/v1/agent/midround-deliveries`` 查询。

前端按 ``delivery_id`` 补写还没有段的那几条，已写过的跳过，所以补写与正常帧同时到达也只落一段。
账本只活在内存里（TTL + 每条流 / 总流数上限），sidecar 重启即清空：此时本轮已随之中断。
"""

from __future__ import annotations

import time
from collections import OrderedDict
from dataclasses import dataclass, field

from app.agent.generated_midround_delivery import MidRoundDelivery, MidRoundDeliveryLedger

#: 账本保留多久（秒）：覆盖宿主断流后查询、前端收尾对账的窗口（与插话已注入记录同口径）。
MIDROUND_LEDGER_TTL_SECONDS = 30 * 60
#: 每条流最多记几条送达（同一检查点最多两条，一轮里检查点有限）。
MIDROUND_LEDGER_MAX_PER_STREAM = 32
#: 最多记多少条流；超出按记录先后淘汰最旧的。
MIDROUND_LEDGER_MAX_STREAMS = 256
#: 收尾帧与查询结果里清单的字段名（协议 ``MidRoundDeliveryLedger``）。
LEDGER_FIELD = next(iter(MidRoundDeliveryLedger.__required_keys__))

StreamKey = tuple[str, str]


@dataclass(slots=True)
class _StreamLedger:
    deliveries: list[MidRoundDelivery] = field(default_factory=list)
    touched_at: float = field(default_factory=time.monotonic)


_ledgers: OrderedDict[StreamKey, _StreamLedger] = OrderedDict()


def stream_key(thread_id: str, stream_id: str | None) -> StreamKey:
    """与 ``cancel_state`` / ``user_steer`` 同口径：没有 stream_id 时退回 thread_id。"""
    return thread_id, stream_id or thread_id


def _prune(now: float) -> None:
    for key in [key for key, entry in _ledgers.items() if now - entry.touched_at > MIDROUND_LEDGER_TTL_SECONDS]:
        _ledgers.pop(key, None)
    while len(_ledgers) > MIDROUND_LEDGER_MAX_STREAMS:
        _ledgers.popitem(last=False)


def record(thread_id: str, stream_id: str | None, delivery: MidRoundDelivery) -> None:
    """记下一条已注入的送达；同一 ``delivery_id`` 重复记录幂等。没有 thread_id 时不记。"""
    if not thread_id or not delivery.get("delivery_id"):
        return
    now = time.monotonic()
    _prune(now)
    key = stream_key(thread_id, stream_id)
    entry = _ledgers.setdefault(key, _StreamLedger())
    entry.touched_at = now
    _ledgers.move_to_end(key)
    if any(item["delivery_id"] == delivery["delivery_id"] for item in entry.deliveries):
        return
    entry.deliveries.append(delivery)
    del entry.deliveries[:-MIDROUND_LEDGER_MAX_PER_STREAM]


def deliveries(thread_id: str, stream_id: str | None) -> list[MidRoundDelivery]:
    """本条流已注入的送达（按注入顺序）；过期或没有时为空。"""
    _prune(time.monotonic())
    entry = _ledgers.get(stream_key(thread_id, stream_id)) if thread_id else None
    return list(entry.deliveries) if entry is not None else []


def ledger(thread_id: str, stream_id: str | None) -> MidRoundDeliveryLedger:
    """查询接口的返回体：清单恒在（可能为空）。"""
    return MidRoundDeliveryLedger(midround_deliveries=[dict(item) for item in deliveries(thread_id, stream_id)])


def terminal_fields(thread_id: str, stream_id: str | None) -> dict[str, list[dict[str, object]]]:
    """收尾帧的附加字段：本条流注入过送达时才带清单，没有就不加字段。"""
    items = ledger(thread_id, stream_id)[LEDGER_FIELD]
    return {LEDGER_FIELD: items} if items else {}


def reset_for_tests() -> None:
    _ledgers.clear()
