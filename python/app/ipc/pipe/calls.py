"""sidecar 发起、宿主处理的调用（对齐稿 v0.1 §1.3～§1.6；`net.upstream` 等）。

    async with server.call(M.NET_UPSTREAM, params, blob=body) as call:
        async for item in call:      # 流式：dict 等 JSON 值 = 一个 `chunk`，bytes = 一块二进制
            ...
    value = await server.request(method, params)     # 一元：直接拿 `ok`

- id 用奇数（宿主偶数），从 `SIDECAR_PARITY` 起按 `ID_STEP` 递增，会话内不复用。
- 附件：`req` 带 `blob: true`，之后按上传窗口发二进制块，最后 `end`；宿主消费半个窗口回一个 `credit`。
- 回包：`chunk`/二进制按 seq 到达，每取走一帧记一次消费（半个窗口回一个 `credit`）；`end` 收尾，
  `res` 带 `ok` 或 `err`（`err` 抛 `PipeError`）。seq 跳号按协议错误断开管道。
- 提前退出（`break`、异常、任务取消）时调用还没收尾，就发 `cancel`；之后到的帧直接丢弃。
- 管道断开时在途调用一律抛 `PIPE_PEER_GONE`；之后新发起的调用同样。
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterable, AsyncIterator
from dataclasses import dataclass, field
from typing import Any

from .flow import CreditBack, FrameWriter, StreamStopped, Window
from .frames import Binary, FrameError, PipeClosed, encode_binary, encode_msg, field_int
from .registry import PipeError
from .spec import CHUNK_BYTES, ID_STEP, SIDECAR_PARITY, E, F, K

Blob = bytes | bytearray | memoryview | AsyncIterable[bytes]


@dataclass(frozen=True, slots=True)
class _Chunk:
    data: Any


@dataclass(frozen=True, slots=True)
class _Ok:
    value: Any


class _End:
    """流式回包的 `end`。"""


_END = _End()


@dataclass(eq=False, slots=True)
class _Pending:
    id: int
    inbox: asyncio.Queue[Any] = field(default_factory=asyncio.Queue)
    upload: Window = field(default_factory=Window)
    # 回包流下一帧的 seq。
    seq: int = 0


def peer_gone() -> PipeError:
    return PipeError(E.PEER_GONE, "host pipe is closed")


async def _pieces(blob: Blob) -> AsyncIterator[bytes]:
    if isinstance(blob, bytes | bytearray | memoryview):
        yield bytes(blob)
        return
    async for piece in blob:
        yield bytes(piece)


class Calls:
    """本端发起的调用表；读循环把奇数 id 的回包帧交给它。"""

    def __init__(self, writer: FrameWriter) -> None:
        self._writer = writer
        self._next_id = SIDECAR_PARITY
        self._live: dict[int, _Pending] = {}
        self._closed = False

    async def open(self, msg: dict[str, Any]) -> _Pending:
        if self._closed:
            raise peer_gone()
        pending = _Pending(self._next_id)
        self._next_id += ID_STEP
        self._live[pending.id] = pending
        try:
            await self._writer.send_data(encode_msg({F.KIND: K.REQ, F.ID: pending.id, **msg}))
        except PipeClosed:
            self._live.pop(pending.id, None)
            raise peer_gone() from None
        return pending

    async def upload(self, pending: _Pending, blob: Blob) -> None:
        seq = 0
        try:
            async for piece in _pieces(blob):
                for start in range(0, len(piece), CHUNK_BYTES):
                    await pending.upload.take()
                    await self._writer.send_data(encode_binary(pending.id, seq, piece[start : start + CHUNK_BYTES]))
                    seq += 1
            await self._writer.send_data(encode_msg({F.KIND: K.END, F.ID: pending.id, F.SEQ: seq}))
        except (StreamStopped, PipeClosed):
            return
        except Exception as exc:
            # 附件来源自己出错：取消调用，把异常交给读回包的一方。
            if self.forget(pending):
                self.cancel(pending.id)
                pending.inbox.put_nowait(exc)

    def forget(self, pending: _Pending) -> bool:
        """不再收这个调用的回包；返回它是否还在途（在途的要发 `cancel`）。"""
        pending.upload.close()
        return self._live.pop(pending.id, None) is not None

    def cancel(self, request_id: int) -> None:
        self._writer.send_ctrl({F.KIND: K.CANCEL, F.ID: request_id})

    def _in_order(self, request_id: int, seq: int) -> _Pending | None:
        pending = self._live.get(request_id)
        if pending is None:
            return None
        if seq != pending.seq:
            raise FrameError(f"call {request_id}: expected seq {pending.seq}, got {seq}")
        pending.seq += 1
        return pending

    def binary(self, frame: Binary) -> None:
        if (pending := self._in_order(frame.id, frame.seq)) is not None:
            pending.inbox.put_nowait(frame.data)

    def chunk(self, frame: dict[str, Any]) -> None:
        pending = self._in_order(field_int(frame, F.ID), field_int(frame, F.SEQ))
        if pending is not None:
            pending.inbox.put_nowait(_Chunk(frame.get(F.DATA)))

    def end(self, frame: dict[str, Any]) -> None:
        pending = self._in_order(field_int(frame, F.ID), field_int(frame, F.SEQ))
        if pending is not None and self.forget(pending):
            pending.inbox.put_nowait(_END)

    def res(self, frame: dict[str, Any]) -> None:
        pending = self._live.get(field_int(frame, F.ID))
        if pending is None:
            return
        err = frame.get(F.ERR)
        if err is not None:
            if not isinstance(err, dict) or not isinstance(err.get(F.CODE), str):
                raise FrameError("res err needs a string code")
            item: Any = PipeError(err[F.CODE], str(err.get(F.MESSAGE, "")), err.get(F.DETAIL))
        else:
            item = _Ok(frame.get(F.OK))
        self.forget(pending)
        pending.inbox.put_nowait(item)

    def credit(self, request_id: int, n: int) -> None:
        pending = self._live.get(request_id)
        if pending is not None:
            pending.upload.add(n)

    def close_all(self) -> None:
        self._closed = True
        for pending in self._live.values():
            pending.upload.close()
            pending.inbox.put_nowait(peer_gone())
        self._live.clear()


class Call:
    """一次发起的调用。`async with` 发出 `req`，退出时没收尾就 `cancel`。"""

    def __init__(
        self,
        calls: Calls,
        writer: FrameWriter,
        msg: dict[str, Any],
        blob: Blob | None,
    ) -> None:
        self._calls = calls
        self._writer = writer
        self._msg = msg
        self._blob = blob
        self._pending: _Pending | None = None
        self._credit: CreditBack | None = None
        self._upload: asyncio.Task[None] | None = None
        self._done = False
        # 一元调用的 `ok`；流式调用收尾后仍为 None。
        self.result: Any = None

    async def start(self) -> None:
        if self._pending is not None:
            raise RuntimeError("pipe call already started")
        msg = dict(self._msg)
        if self._blob is not None:
            msg[F.BLOB] = True
        self._pending = await self._calls.open(msg)
        self._credit = CreditBack(self._writer.send_ctrl, self._pending.id)
        if self._blob is not None:
            self._upload = asyncio.create_task(self._calls.upload(self._pending, self._blob))

    async def __aenter__(self) -> Call:
        await self.start()
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.aclose()

    def __aiter__(self) -> Call:
        return self

    async def __anext__(self) -> Any:
        if self._pending is None:
            raise RuntimeError("pipe call not started")
        if self._done:
            raise StopAsyncIteration
        item = await self._pending.inbox.get()
        if isinstance(item, _Chunk | bytes):
            assert self._credit is not None
            self._credit.consumed_one()
            return item.data if isinstance(item, _Chunk) else item
        self._done = True
        if isinstance(item, BaseException):
            raise item
        if isinstance(item, _Ok):
            self.result = item.value
        raise StopAsyncIteration

    async def value(self) -> Any:
        """读到收尾，返回 `ok`。只给一元方法用：流式方法的中间帧会被丢掉。"""
        async for _ in self:
            pass
        return self.result

    async def aclose(self) -> None:
        if self._pending is not None and not self._done and self._calls.forget(self._pending):
            self._calls.cancel(self._pending.id)
        self._done = True
        if self._upload is not None:
            self._upload.cancel()
            # 只等它退出，不吞掉本任务自己被取消。
            await asyncio.gather(self._upload, return_exceptions=True)
