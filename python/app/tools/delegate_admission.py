"""子代理派发的排队名额（#26）：direct 直写名额与后台名额满时按先来后到排队，轮到了自动开始。

每个对话、每类名额一条 FIFO 队列：只有排头的人能取名额（``try_take`` 同步地检查并占用，中间没有
``await``，不会被插队），名额让出时（``pulse``）叫醒排队的人重新检查。排队的人有最长等待时间；
派它的那一轮被用户中断（流的取消事件被 set）时抛 ``TurnCancelled``，排队的任务跟着撤掉。
队列里有人时，新来的派发也要排在后面，不能趁名额刚让出时抢先。
"""

from __future__ import annotations

import asyncio
import contextlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field

from app.api.agent import cancel_state
from app.tools.delegate_constants import SUBAGENT_QUEUE_RECHECK_SECONDS as RECHECK_SECONDS

#: 名额种类：本对话 ``workspace="direct"`` 的可写子代理 / 后台子代理。
KIND_DIRECT = "direct"
KIND_BACKGROUND = "background"

DIRECT_BUSY = "direct_busy"

TryTake = Callable[[], bool]
OnPosition = Callable[[int], Awaitable[None]]


class TurnCancelled(Exception):
    """派发排队任务的那一轮被用户中断：排队中的任务撤掉，不在以后自己跑起来。"""


@dataclass
class _Queue:
    keys: list[str] = field(default_factory=list)
    changed: asyncio.Event = field(default_factory=asyncio.Event)

    def pulse(self) -> None:
        self.changed.set()
        self.changed = asyncio.Event()


_queues: dict[tuple[str, str], _Queue] = {}
_direct_running: set[str] = set()
#: 判定可以直接开、还没登记进后台的派发（按对话、worker_id）：它在 prepare 期间已算占用一个后台名额。
_background_reserved: dict[str, set[str]] = {}


def direct_busy_error() -> str:
    return json.dumps(
        {
            "error": {
                "code": DIRECT_BUSY,
                "message": '本对话已有一个 workspace="direct" 的可写子代理在跑。需要并行改动时用默认的 workspace="sandbox"'
                "（各自在独立分支里改），或等它结束再派。",
            }
        },
        ensure_ascii=False,
    )


def try_claim_direct(parent_thread_id: str) -> bool:
    if parent_thread_id in _direct_running:
        return False
    _direct_running.add(parent_thread_id)
    return True


def claim_direct(parent_thread_id: str) -> str | None:
    """不在沙箱里的 operator 同一对话同时只能有一个：它们都写主工作区。占用成功返回 None。

    有人在排队时也算占着：名额留给排头的人。
    """
    if contended(parent_thread_id, KIND_DIRECT) or not try_claim_direct(parent_thread_id):
        return direct_busy_error()
    return None


def direct_available(parent_thread_id: str) -> bool:
    return parent_thread_id not in _direct_running and not contended(parent_thread_id, KIND_DIRECT)


def release_direct(parent_thread_id: str) -> None:
    _direct_running.discard(parent_thread_id)
    direct_freed(parent_thread_id)


def reserve_background(parent_thread_id: str, worker_id: str) -> None:
    """占住一个后台名额（调用方须在判定名额的同一段同步代码里调用）。"""
    _background_reserved.setdefault(parent_thread_id, set()).add(worker_id)


def background_reserved(parent_thread_id: str) -> int:
    return len(_background_reserved.get(parent_thread_id, ()))


def _drop_reservation(parent_thread_id: str, worker_id: str) -> bool:
    reserved = _background_reserved.get(parent_thread_id)
    if reserved is None or worker_id not in reserved:
        return False
    reserved.discard(worker_id)
    if not reserved:
        _background_reserved.pop(parent_thread_id, None)
    return True


def release_background(parent_thread_id: str, worker_id: str) -> None:
    """派发没开成（失败、异常、取消）：还回预留的名额并叫醒排队的人。只还这个 worker 的，重复调用无副作用。"""
    if _drop_reservation(parent_thread_id, worker_id):
        slot_freed(parent_thread_id)


def adopt_background(parent_thread_id: str, worker_id: str) -> None:
    """预留转正：后台任务已登记、按 running 计数，这里只去掉预留，不叫醒排队的人。"""
    _drop_reservation(parent_thread_id, worker_id)


def _queue(parent_thread_id: str, kind: str) -> _Queue:
    key = (parent_thread_id, kind)
    return _queues.get(key) or _queues.setdefault(key, _Queue())


def queue_length(parent_thread_id: str, kind: str) -> int:
    queue = _queues.get((parent_thread_id, kind))
    return len(queue.keys) if queue else 0


def contended(parent_thread_id: str, kind: str) -> bool:
    """这类名额已经有人在排队：新来的也得排在后面。"""
    return queue_length(parent_thread_id, kind) > 0


def enqueue(parent_thread_id: str, kind: str, key: str) -> int:
    """排到队尾，返回排第几位（从 1 起）；已在队里时返回现在的位置。"""
    queue = _queue(parent_thread_id, kind)
    if key not in queue.keys:
        queue.keys.append(key)
    return queue.keys.index(key) + 1


def discard(parent_thread_id: str, kind: str, key: str) -> None:
    queue = _queues.get((parent_thread_id, kind))
    if queue is None or key not in queue.keys:
        return
    queue.keys.remove(key)
    queue.pulse()
    if not queue.keys:
        _queues.pop((parent_thread_id, kind), None)


def pulse(parent_thread_id: str, kind: str) -> None:
    """名额让出来了：叫醒排队的人重新检查。"""
    queue = _queues.get((parent_thread_id, kind))
    if queue is not None:
        queue.pulse()


def direct_freed(parent_thread_id: str) -> None:
    pulse(parent_thread_id, KIND_DIRECT)


def slot_freed(parent_thread_id: str) -> None:
    pulse(parent_thread_id, KIND_BACKGROUND)


def turn_cancel_event(spawn_key: str) -> asyncio.Event | None:
    """派发时那一轮的取消事件；那一轮正常结束后它不会被 set，排队的任务照常等下去。"""
    return cancel_state._stream_cancel_events.get(spawn_key) if spawn_key else None


async def _wait_change(changed: asyncio.Event, cancel_event: asyncio.Event | None, timeout: float) -> None:
    waiters = [asyncio.ensure_future(changed.wait())]
    if cancel_event is not None:
        waiters.append(asyncio.ensure_future(cancel_event.wait()))
    try:
        await asyncio.wait(waiters, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for waiter in waiters:
            waiter.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await waiter


async def wait_turn(
    parent_thread_id: str,
    kind: str,
    key: str,
    try_take: TryTake,
    on_position: OnPosition,
    max_wait_seconds: float,
    cancel_event: asyncio.Event | None = None,
) -> bool:
    """排队直到取到名额（True）或等满 ``max_wait_seconds``（False）。无论怎样结束都离开队列。

    排位变化时回调 ``on_position``；``cancel_event`` 被 set 时抛 ``TurnCancelled``。
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + max_wait_seconds
    reported = 0
    try:
        while True:
            position = enqueue(parent_thread_id, kind, key)
            # 先拿住这一刻的变化信号再检查：检查之后、开始等之前（含 on_position 里的 await）有人让出名额时，
            # 它已被 set，下面立刻返回重查；等到了再取就会取到换上的新信号，漏掉叫醒干等 RECHECK_SECONDS。
            changed = _queue(parent_thread_id, kind).changed
            if cancel_event is not None and cancel_event.is_set():
                raise TurnCancelled()
            if position == 1 and try_take():
                return True
            if position != reported:
                reported = position
                await on_position(position)
            remaining = deadline - loop.time()
            if remaining <= 0:
                return False
            await _wait_change(changed, cancel_event, min(remaining, RECHECK_SECONDS))
    finally:
        discard(parent_thread_id, kind, key)


def reset_for_tests() -> None:
    _queues.clear()
    _direct_running.clear()
    _background_reserved.clear()
