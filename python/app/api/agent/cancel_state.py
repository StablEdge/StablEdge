"""Sidecar agent stream 的取消状态管理。

把 `agent_routes.py` 中的取消相关私有 helper 迁出，集中在本模块管理：

1. **`_pending_cancel_streams` 容量管控**

   `第二轮深度评审修复 (_pending_cancel_streams 无界增长)`：旧实现在
   `/agent/cancel` 没有命中 event 时无差别 `add` 到
   `_pending_cancel_streams`；如果该 stream_id 已经
   `_unregister_stream_cancel` 完成（流正常结束），它**永远不会**再被注
   册——`_pending_cancel_streams` 因此持续累积每条历史 stream 的
   cancel_key（`turn-assistant-<ts>`），长期运行下变成内存泄漏。

   新实现：

   - **completed LRU**：`_unregister_stream_cancel` 把已完成的
     `cancel_key`（仅当来自 stream_id；thread_id 兜底键不入 LRU，因为
     thread_id 在新建会话时会被复用）记入 `_completed_streams`，容量上
     限 `_COMPLETED_STREAMS_MAX`，FIFO 淘汰。
   - **`_cancel_stream` 三分支**：已注册 event → `event.set()`；
     cancel_key 命中 completed LRU → 直接返回，**不入 pending**（旧流尾
     巴的迟到 cancel）；否则 → 进 `_pending_cancel_streams`，容量上限
     `_PENDING_CANCEL_MAX`，FIFO 淘汰最早条目（先到先丢，避免恶意 / 异
     常上游把内存撑爆）。

   选择 `OrderedDict` 而非 `deque + set`：单数据结构同时承载 FIFO 顺序与
   `O(1)` 包含查询，少一份冗余状态、清理时不会出现 deque 与 set 不同步
   的退化分支。

2. **守卫**

   `/cancel` 等路由只接受宿主经私有管道自己发的请求（`app.api.transport.require_host_internal`），
   前端经宿主代发的调不到。
"""

from __future__ import annotations

import asyncio
import logging
from collections import OrderedDict
from typing import Literal

from .sse import REASON_ABORTED, SSE, sse_frame

logger = logging.getLogger(__name__)

# `SSE_TYPE_DONE` / `SSE_TYPE_ERROR` / `SSE_REASON_ABORTED` 三个老名字保留为
# 模块级别名，避免外部脚本（host 端、test_agent_stream_cancel.py 之类）在 P7-6
# 拆分窗口期破坏；canonical 真源是 `agent.sse.SSE.*` / `agent.sse.REASON_ABORTED`。
SSE_TYPE_DONE = SSE.DONE
SSE_TYPE_ERROR = SSE.ERROR
SSE_REASON_ABORTED = REASON_ABORTED
_ABORTED_DONE_FRAME = sse_frame(SSE.DONE, reason=REASON_ABORTED)

# `_cancel_stream` 的三种结果：
# - `cancelled`：命中已注册 event，真的中止了一次正在跑的 stream；
# - `completed_noop`：cancel_key 已在 completed LRU，旧 stream 已正常结束，本次 cancel 不做任何事；
# - `armed`：先到 cancel 后到 register 的边界，已写入 pending，等下一个相同 cancel_key 的
#   `_register_stream_cancel` 立即把 event set。
#
# 三态返回让 `/cancel` wire 可以暴露真实状态（保留 `cancelled: bool` 兼容旧前端，新增
# `state: <Literal>` 字段供前端区分"真取消"vs"noop"vs"armed"）。
CancelOutcome = Literal["cancelled", "completed_noop", "armed"]

_COMPLETED_STREAMS_MAX = 1024
_PENDING_CANCEL_MAX = 256

_stream_cancel_events: dict[str, asyncio.Event] = {}
_stream_cancel_threads: dict[str, str] = {}
_pending_cancel_streams: OrderedDict[str, None] = OrderedDict()
_completed_streams: OrderedDict[str, None] = OrderedDict()
_stream_cancel_lock = asyncio.Lock()


def _record_pending_cancel(cancel_key: str) -> None:
    """加入 pending cancel；满容量时淘汰最早条目。仅在持有 _stream_cancel_lock 时调用。"""
    if cancel_key in _pending_cancel_streams:
        _pending_cancel_streams.move_to_end(cancel_key)
        return
    _pending_cancel_streams[cancel_key] = None
    while len(_pending_cancel_streams) > _PENDING_CANCEL_MAX:
        _pending_cancel_streams.popitem(last=False)


def _consume_pending_cancel(cancel_key: str) -> bool:
    """若 cancel_key 在 pending 集合内则消费并返回 True。仅在持有 _stream_cancel_lock 时调用。"""
    if cancel_key in _pending_cancel_streams:
        _pending_cancel_streams.pop(cancel_key, None)
        return True
    return False


def _record_completed_stream(cancel_key: str) -> None:
    """记录已完成 stream；满容量时淘汰最早条目。仅在持有 _stream_cancel_lock 时调用。"""
    if cancel_key in _completed_streams:
        _completed_streams.move_to_end(cancel_key)
        return
    _completed_streams[cancel_key] = None
    while len(_completed_streams) > _COMPLETED_STREAMS_MAX:
        _completed_streams.popitem(last=False)


async def _register_stream_cancel(thread_id: str, stream_id: str | None = None) -> asyncio.Event:
    event = asyncio.Event()
    cancel_key = stream_id or thread_id
    async with _stream_cancel_lock:
        previous_key = _stream_cancel_threads.get(thread_id)
        if previous_key is not None:
            previous = _stream_cancel_events.get(previous_key)
            if previous is not None:
                previous.set()
        _stream_cancel_events[cancel_key] = event
        _stream_cancel_threads[thread_id] = cancel_key
        if _consume_pending_cancel(cancel_key):
            event.set()
    return event


async def _unregister_stream_cancel(
    thread_id: str,
    event: asyncio.Event,
    stream_id: str | None = None,
) -> None:
    cancel_key = stream_id or thread_id
    async with _stream_cancel_lock:
        if _stream_cancel_events.get(cancel_key) is event:
            _stream_cancel_events.pop(cancel_key, None)
            if _stream_cancel_threads.get(thread_id) == cancel_key:
                _stream_cancel_threads.pop(thread_id, None)
            # 仅 stream_id 维度的键纳入 completed LRU：thread_id 兜底键会
            # 在新会话里被复用，命中 LRU 会让真正的"先取消后注册"被误吞。
            if stream_id and cancel_key == stream_id:
                _record_completed_stream(cancel_key)


async def _cancel_stream(thread_id: str, stream_id: str | None = None) -> CancelOutcome:
    async with _stream_cancel_lock:
        cancel_key = stream_id or _stream_cancel_threads.get(thread_id) or thread_id
        event = _stream_cancel_events.get(cancel_key)
        if event is not None:
            event.set()
            outcome: CancelOutcome = "cancelled"
        # 旧流尾巴的迟到 cancel：cancel_key 已记 completed → 直接 noop，
        # 不入 pending（消除"_pending_cancel_streams 持续累积已结束 stream
        # 的 cancel_key"的内存泄漏）。
        elif cancel_key in _completed_streams:
            outcome = "completed_noop"
        else:
            # 真正的"先取消后注册"：进 pending（容量受 _PENDING_CANCEL_MAX 上限保护），
            # 等下一次相同 cancel_key 的 `_register_stream_cancel` 把 event set。
            _record_pending_cancel(cancel_key)
            outcome = "armed"
    # 取消链路可观测：只记 stream_id 与三态结果，不记用户消息 / 工具入参。
    logger.info(
        "agent cancel outcome stream_id=%s outcome=%s",
        stream_id or "<thread-fallback>",
        outcome,
    )
    return outcome


def thread_stream_registered(thread_id: str) -> bool:
    """该对话还有一条主流登记着（含已请求中止、尚未收尾的）：它派的子代理可能还没登记到 delegate_cancel。"""
    return thread_id in _stream_cancel_threads
