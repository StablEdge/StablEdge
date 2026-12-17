"""写任务与流控（对齐稿 v0.1 §1.5）。

- 每端只有一个写任务：控制帧（`res`、`cancel`、`credit`、`note`、握手）走优先通道，数据帧（`chunk`、
  二进制、`end`、流后的 `res`）走有界队列，满了生产方 `await`，不丢帧。
- 每个流一个发送窗口，每发一帧占一格；接收方每消费半个窗口回一个 `credit`。
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Callable
from typing import Any, Protocol

from .frames import FrameError, PipeClosed, encode_msg
from .spec import WINDOW, WRITE_QUEUE, F, K


class Sink(Protocol):
    async def write(self, data: bytes) -> None: ...

    def close(self) -> None: ...


class StreamStopped(Exception):
    """窗口被关：调用已取消或管道已断。"""


class FrameWriter:
    def __init__(self, sink: Sink) -> None:
        self._sink = sink
        self._ctrl: deque[bytes] = deque()
        self._data: asyncio.Queue[bytes] = asyncio.Queue(WRITE_QUEUE)
        self._wake = asyncio.Event()
        self._closed = False

    def send_ctrl(self, msg: dict[str, Any]) -> None:
        if self._closed:
            return
        self._ctrl.append(encode_msg(msg))
        self._wake.set()

    async def send_data(self, frame: bytes) -> None:
        if self._closed:
            raise PipeClosed
        await self._data.put(frame)
        self._wake.set()

    def close(self) -> None:
        """不再收新帧；已排队的写完后 `run` 返回。"""
        self._closed = True
        self._wake.set()

    async def run(self) -> None:
        try:
            while True:
                if self._ctrl:
                    frame = self._ctrl.popleft()
                elif not self._data.empty():
                    frame = self._data.get_nowait()
                elif self._closed:
                    return
                else:
                    self._wake.clear()
                    await self._wake.wait()
                    continue
                await self._sink.write(frame)
        finally:
            self._closed = True
            self._sink.close()


class Window:
    """一个流的发送窗口。"""

    def __init__(self) -> None:
        self._available = WINDOW
        self._changed = asyncio.Event()
        self._closed = False

    async def take(self) -> None:
        while True:
            if self._closed:
                raise StreamStopped
            if self._available:
                self._available -= 1
                return
            self._changed.clear()
            await self._changed.wait()

    def add(self, n: int) -> None:
        # 诚实的对端只会还已消费的帧，窗口不可能超过初始值。
        if n <= 0 or self._available + n > WINDOW:
            raise FrameError(f"credit {n} overflows the window")
        self._available += n
        self._changed.set()

    def close(self) -> None:
        self._closed = True
        self._changed.set()


class CreditBack:
    """接收端：每消费半个窗口回一个 `credit`。"""

    def __init__(self, send_ctrl: Callable[[dict[str, Any]], None], request_id: int) -> None:
        self._send_ctrl = send_ctrl
        self._id = request_id
        self._consumed = 0

    def consumed_one(self) -> None:
        self._consumed += 1
        if self._consumed >= WINDOW // 2:
            self._send_ctrl({F.KIND: K.CREDIT, F.ID: self._id, F.N: self._consumed})
            self._consumed = 0
