"""``EventBus``：同步 emit、不限长、单消费者（阶段2 对齐稿 §4.2）。

为什么同步、不设上限：LangChain 回调在发出点同步入队（``astream_events`` 内部也是不限长的内存流），
事件顺序就是代码执行顺序。总线照做，并发工具、模型流、custom 事件之间的相对顺序才和现在一样
（SSE 逐帧一致的前提）。设上限要么阻塞生产者、改变调度顺序，要么丢事件。

``emit`` 可以从别的线程调（``asyncio.to_thread`` 里的工具）：经 ``call_soon_threadsafe`` 回到总线所在的
事件循环再盖章入队，所以 ``seq`` 的顺序就是入队顺序。
"""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import AsyncIterator, Callable
from typing import Final, Protocol

from app.agent.eventbus.constants import SEQ_START
from app.agent.eventbus.events import BusEvent

logger = logging.getLogger(__name__)

_CLOSED: Final = object()


class EventTarget(Protocol):
    """事件出口：总线本身，或 detached scope 的回调。"""

    @property
    def closed(self) -> bool: ...

    def emit(self, event: BusEvent) -> None: ...


class EventBus:
    def __init__(self) -> None:
        self._queue: asyncio.Queue[object] = asyncio.Queue()
        self._loop = asyncio.get_running_loop()
        self._thread = threading.get_ident()
        self._next_seq = SEQ_START
        self._closed = False
        self._error: BaseException | None = None

    @property
    def closed(self) -> bool:
        return self._closed

    def emit(self, event: BusEvent) -> None:
        """同步、不阻塞。总线已关时静默丢弃（同父 run 结束后 LC 回调无处可去）。"""
        if threading.get_ident() == self._thread:
            self._put(event)
            return
        try:
            self._loop.call_soon_threadsafe(self._put, event)
        except RuntimeError:  # 事件循环已关
            logger.debug("event bus loop closed, dropped %s %s", event.kind, event.name)

    def _put(self, event: BusEvent) -> None:
        if self._closed:
            logger.debug("event bus closed, dropped %s %s", event.kind, event.name)
            return
        self._queue.put_nowait(event.stamped(self._next_seq))
        self._next_seq += 1

    def close(self, error: BaseException | None = None) -> None:
        """幂等。``error`` 非空时，消费者读完已入队的事件后在末尾抛出它。"""
        if threading.get_ident() != self._thread:
            self._loop.call_soon_threadsafe(self.close, error)
            return
        if self._closed:
            return
        self._closed = True
        self._error = error
        self._queue.put_nowait(_CLOSED)

    async def stream(self) -> AsyncIterator[BusEvent]:
        """单消费者：读到关闭为止；关闭前已入队的事件一条不丢。"""
        while True:
            item = await self._queue.get()
            if not isinstance(item, BusEvent):  # 只有 _CLOSED 一种非事件
                break
            yield item
        if self._error is not None:
            raise self._error


class CallbackTarget:
    """detached scope 的出口：把事件交给一个同步回调（如后台子代理的 ``route_event``）。回调异常只记日志。"""

    def __init__(self, callback: Callable[[BusEvent], None]) -> None:
        self._callback = callback

    @property
    def closed(self) -> bool:
        return False

    def emit(self, event: BusEvent) -> None:
        try:
            self._callback(event)
        except Exception:
            logger.warning("detached event sink failed for %s %s", event.kind, event.name, exc_info=True)
