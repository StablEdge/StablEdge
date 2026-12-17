"""主对话运行中插话的收件箱（排队消息 ↑ 改为静默插话）。

用户在主对话生成中点排队消息的 ↑：前端经宿主 ``POST /api/v1/agent/steer`` 把这条消息投进
本模块，主图从工具回到思考前的 ``background_inbox`` 检查点取出，作为一条用户消息接在本批工具
结果之后，当前生成不被打断。

- 收件箱按 ``(thread_id, stream_id)`` 分桶，只收给还活着的那条流；同一 ``steer_id`` 重复投递幂等。
- 流收尾时 ``close`` 取走没被看到的插话 id（随 done 帧回给前端还原成普通排队项）并把这条流记为
  已关闭，之后再投递一律 ``not_running``，不会落进已经没人取的桶里。
- 已注入的插话在这里留一份短期记录（TTL + 每对话上限）：注入后、前端收到 ``user_steer_applied``
  之前断流时，前端带同一 ``steer_id`` 查询（``probe``），以这里为准补写插话段，绝不重发。
- 另一条对话的 Agent 用 ``conversation(delivery="steer")`` 发来的信（``KIND_PEER``）也挂在同一个桶里：
  ``steer_id`` 是 Host 的认领 id，由 ``peer_steer_inbox`` 取走；收尾时没被看到的不回给前端，
  Host 按认领 id 结算，把信放回队列走普通来信轮。
"""

from __future__ import annotations

import time
from collections import OrderedDict
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

# 插话注入后的自定义事件（流层原样翻译为同名 SSE 帧）；真源在 ``eventbus.names``，旧位置转导出，0.4.7 删。
from app.agent.eventbus.names import CUSTOM_EVENT_USER_STEER_APPLIED as CUSTOM_EVENT_USER_STEER_APPLIED
from app.api.agent import cancel_state

#: 插话正文的长度上限（字符），与前端 ``USER_STEER_MAX_CHARS`` 一致；超出直接拒绝，前端改走停止并发送。
USER_STEER_MAX_CHARS = 20000
#: ``steer_id`` 的长度上限（前端用 ``crypto.randomUUID``）。
USER_STEER_ID_MAX_CHARS = 128
#: 每条流最多挂起几条还没被看到的插话。
USER_STEER_MAX_PENDING = 8
#: 已注入记录保留多久（秒）：覆盖断流后前端重连查询的窗口。
USER_STEER_APPLIED_TTL_SECONDS = 30 * 60
#: 每个对话最多保留几条已注入记录；超出按注入先后淘汰最旧的。
USER_STEER_APPLIED_MAX_PER_THREAD = 32
#: 记住多少条已关闭的流：收尾后的迟到投递据此拒绝。
USER_STEER_CLOSED_STREAMS_MAX = 256

#: done 帧里没被看到的插话 id 列表的字段名（前端 ``streamEnd`` 读同名字段）。
DONE_UNCONSUMED_KEY = "unconsumed_steer_ids"

OUTCOME_ACCEPTED = "accepted"
OUTCOME_ALREADY_APPLIED = "already_applied"
OUTCOME_NOT_RUNNING = "not_running"
OUTCOME_UNKNOWN = "unknown"
ERR_EMPTY = "empty"
ERR_TOO_LONG = "too_long"
ERR_INVALID_ID = "invalid_id"
ERR_FULL = "full"

#: 挂起项来源：用户插话 / 另一条对话的 Agent 插话。
KIND_USER = "user"
KIND_PEER = "peer"
#: peer 插话的正文上限：Host 渲染后的 ``<peer-message>``（单条正文 16K 字符 + 标签与标题）。
PEER_STEER_MAX_CHARS = 40000

StreamKey = tuple[str, str]


@dataclass(frozen=True, slots=True)
class PendingSteer:
    steer_id: str
    text: str
    kind: str = KIND_USER
    #: ``KIND_PEER`` 时是 Host 的 ``PeerMessageView`` 列表（原样外发给前端画气泡）。
    peer_messages: tuple[Mapping[str, Any], ...] = ()


@dataclass(frozen=True, slots=True)
class AppliedSteer:
    steer_id: str
    content: str
    model_content: str
    definition_state: Mapping[str, Any] | None
    applied_at: float = field(default_factory=time.monotonic)

    def payload(self) -> dict[str, Any]:
        """``user_steer_applied`` 帧与查询结果共用的字段。"""
        return {
            "steer_id": self.steer_id,
            "content": self.content,
            "model_content": self.model_content,
            "definition_state": dict(self.definition_state) if self.definition_state is not None else None,
        }


@dataclass(frozen=True, slots=True)
class PostResult:
    outcome: str
    applied: AppliedSteer | None = None

    @property
    def accepted(self) -> bool:
        return self.outcome == OUTCOME_ACCEPTED


_pending: dict[StreamKey, list[PendingSteer]] = {}
_applied: dict[str, OrderedDict[str, AppliedSteer]] = {}
_closed: OrderedDict[StreamKey, None] = OrderedDict()


def stream_key(thread_id: str, stream_id: str | None) -> StreamKey:
    """与 ``cancel_state`` 的取消键同口径：没有 stream_id 时退回 thread_id。"""
    return thread_id, stream_id or thread_id


def _live_stream(thread_id: str) -> StreamKey | None:
    cancel_key = cancel_state._stream_cancel_threads.get(thread_id)
    if cancel_key is None:
        return None
    event = cancel_state._stream_cancel_events.get(cancel_key)
    if event is None or event.is_set():
        return None
    key = (thread_id, cancel_key)
    return None if key in _closed else key


def _validate(steer_id: str, text: str, max_chars: int = USER_STEER_MAX_CHARS) -> str | None:
    if not steer_id or len(steer_id) > USER_STEER_ID_MAX_CHARS:
        return ERR_INVALID_ID
    if not text.strip():
        return ERR_EMPTY
    if len(text) > max_chars:
        return ERR_TOO_LONG
    return None


def _enqueue(thread_id: str, item: PendingSteer, max_chars: int) -> PostResult:
    error = _validate(item.steer_id, item.text, max_chars)
    if error is not None:
        return PostResult(error)
    applied = lookup_applied(thread_id, item.steer_id)
    if applied is not None:
        return PostResult(OUTCOME_ALREADY_APPLIED, applied)
    key = _live_stream(thread_id)
    if key is None:
        return PostResult(OUTCOME_NOT_RUNNING)
    queue = _pending.setdefault(key, [])
    if any(pending.steer_id == item.steer_id for pending in queue):
        return PostResult(OUTCOME_ACCEPTED)
    if len(queue) >= USER_STEER_MAX_PENDING:
        return PostResult(ERR_FULL)
    queue.append(item)
    return PostResult(OUTCOME_ACCEPTED)


def post(thread_id: str, steer_id: str, text: str) -> PostResult:
    """投递一条插话。已注入过的同一 id 返回 ``already_applied`` 与当时的内容，不再入队。"""
    return _enqueue(thread_id, PendingSteer(steer_id=steer_id, text=text), USER_STEER_MAX_CHARS)


def post_peer(thread_id: str, claim_id: str, model_text: str, peer_messages: list[Mapping[str, Any]]) -> PostResult:
    """投递一条 peer 插话：*model_text* 是 Host 渲染好的 ``<peer-message>``，*claim_id* 作 ``steer_id``。"""
    if not peer_messages:
        return PostResult(ERR_EMPTY)
    item = PendingSteer(claim_id, model_text, KIND_PEER, tuple(dict(view) for view in peer_messages))
    return _enqueue(thread_id, item, PEER_STEER_MAX_CHARS)


def probe(thread_id: str, steer_id: str) -> PostResult:
    """只查不投：断流后前端还原挂起项前确认它是否已被注入。"""
    applied = lookup_applied(thread_id, steer_id)
    if applied is not None:
        return PostResult(OUTCOME_ALREADY_APPLIED, applied)
    return PostResult(OUTCOME_UNKNOWN)


def drain(thread_id: str, stream_id: str | None, kind: str = KIND_USER) -> list[PendingSteer]:
    """检查点取走本条流挂起的 *kind* 插话（按投递顺序），别的来源留在桶里。"""
    key = stream_key(thread_id, stream_id)
    queue = _pending.pop(key, [])
    taken = [item for item in queue if item.kind == kind]
    rest = [item for item in queue if item.kind != kind]
    if rest:
        _pending[key] = rest
    return taken


def close(thread_id: str, stream_id: str | None) -> list[str]:
    """流收尾：取走没被看到的用户插话 id 并记下这条流已关闭。重复调用安全（第二次返回空）。

    没被看到的 peer 插话直接丢弃：Host 按认领 id 结算时把信放回队列，不归前端管。
    """
    key = stream_key(thread_id, stream_id)
    leftover = [item.steer_id for item in _pending.pop(key, []) if item.kind == KIND_USER]
    _closed[key] = None
    _closed.move_to_end(key)
    while len(_closed) > USER_STEER_CLOSED_STREAMS_MAX:
        _closed.popitem(last=False)
    return leftover


def done_fields(thread_id: str, stream_id: str | None) -> dict[str, list[str]]:
    """done 帧的附加字段：关闭这条流的收件箱，没被看到的插话 id 交还前端按普通排队消息发。"""
    leftover = close(thread_id, stream_id) if thread_id else []
    return {DONE_UNCONSUMED_KEY: leftover} if leftover else {}


def _prune(thread_id: str, now: float) -> OrderedDict[str, AppliedSteer] | None:
    records = _applied.get(thread_id)
    if records is None:
        return None
    for steer_id in [sid for sid, rec in records.items() if now - rec.applied_at > USER_STEER_APPLIED_TTL_SECONDS]:
        records.pop(steer_id, None)
    if not records:
        _applied.pop(thread_id, None)
        return None
    return records


def record_applied(thread_id: str, applied: AppliedSteer) -> None:
    records = _prune(thread_id, applied.applied_at)
    if records is None:
        records = _applied.setdefault(thread_id, OrderedDict())
    records[applied.steer_id] = applied
    records.move_to_end(applied.steer_id)
    while len(records) > USER_STEER_APPLIED_MAX_PER_THREAD:
        records.popitem(last=False)


def lookup_applied(thread_id: str, steer_id: str) -> AppliedSteer | None:
    records = _prune(thread_id, time.monotonic())
    return records.get(steer_id) if records is not None else None


def reset_for_tests() -> None:
    _pending.clear()
    _applied.clear()
    _closed.clear()
