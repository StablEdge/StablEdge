"""单测夹具：用内存流扮演宿主。只给 `test_*.py` 用。"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

from .frames import Frame, encode_binary, encode_msg, read_frame
from .registry import Registry
from .server import PipeServer
from .spec import F, K

WAIT_S = 5.0
QUIET_S = 0.05


class MemorySink:
    def __init__(self, into: asyncio.StreamReader) -> None:
        self._into = into

    async def write(self, data: bytes) -> None:
        self._into.feed_data(data)

    def close(self) -> None:
        self._into.feed_eof()


class FakeHost:
    def __init__(self) -> None:
        self.to_sidecar = asyncio.StreamReader()
        self.from_sidecar = asyncio.StreamReader()
        self.sink = MemorySink(self.from_sidecar)
        self.server: PipeServer | None = None
        self.task: asyncio.Task[None] | None = None

    def send(self, msg: dict[str, Any]) -> None:
        self.to_sidecar.feed_data(encode_msg(msg))

    def send_binary(self, request_id: int, seq: int, data: bytes) -> None:
        self.to_sidecar.feed_data(encode_binary(request_id, seq, data))

    def req(self, request_id: int, method: str, params: Any = None, **extra: Any) -> None:
        self.send({F.KIND: K.REQ, F.ID: request_id, F.METHOD: method, F.PARAMS: params, **extra})

    async def recv(self) -> Frame:
        return await asyncio.wait_for(read_frame(self.from_sidecar), WAIT_S)

    async def quiet(self) -> bool:
        """`QUIET_S` 内没有新帧。"""
        try:
            await asyncio.wait_for(read_frame(self.from_sidecar), QUIET_S)
        except TimeoutError:
            return True
        return False

    def close(self) -> None:
        self.to_sidecar.feed_eof()

    def start(
        self,
        registry: Registry,
        warmup: Callable[[], Awaitable[None]] | None = None,
        **kwargs: Any,
    ) -> None:
        self.server = PipeServer(self.to_sidecar, self.sink, registry, **kwargs)
        self.task = asyncio.create_task(self.server.serve(warmup))

    async def started(self, registry: Registry) -> None:
        """起会话并收掉 `hello`、`ready`。"""
        self.start(registry)
        for kind in (K.HELLO, K.READY):
            frame = await self.recv()
            assert isinstance(frame, dict) and frame[F.KIND] == kind, frame

    async def stopped(self) -> None:
        assert self.task is not None
        await asyncio.wait_for(self.task, WAIT_S)


async def eventually(check: Callable[[], bool]) -> None:
    async with asyncio.timeout(WAIT_S):
        while not check():
            await asyncio.sleep(0.01)
