"""宿主发来的请求（对齐稿 v0.1 §1.3～§1.6）：每个请求一个 Task，`ready` 之前到的先排队。

- 查方法表；没登记的回 `PIPE_METHOD_NOT_FOUND`（以后在这里兜底转 ASGI）。
- 超时 = min(登记的 `timeout_s`, `deadline_ms`)。
- `cancel`：取消 Task、关窗口、立即回 `PIPE_CANCELLED`；之后 Task 不再回包。
- 附件二进制按 seq 收进队列，处理函数经 `ctx.blob` 逐块读，消费时回 `credit`。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from .flow import CreditBack, StreamStopped, Window
from .frames import FrameError, PipeClosed, encode_binary, encode_msg, field_int
from .registry import STREAM, CallContext, Method, PipeError
from .spec import CHUNK_BYTES, MS_PER_S, E, F, K

if TYPE_CHECKING:
    from .server import PipeServer

logger = logging.getLogger(__name__)


@dataclass(eq=False, slots=True)
class Incoming:
    id: int
    cancellable: bool
    window: Window = field(default_factory=Window)
    task: asyncio.Task[None] | None = None
    blob: asyncio.Queue[bytes | None] | None = None
    blob_open: bool = False
    blob_seq: int = 0
    # 回包流已发的帧数，也是下一帧的 seq。
    sent: int = 0


def _res(request_id: int, *, ok: Any = None, err: dict[str, Any] | None = None) -> dict[str, Any]:
    if err is not None:
        return {F.KIND: K.RES, F.ID: request_id, F.ERR: err}
    return {F.KIND: K.RES, F.ID: request_id, F.OK: ok}


def _err(code: str, message: str) -> dict[str, Any]:
    return {F.CODE: code, F.MESSAGE: message}


class Requests:
    def __init__(self, server: PipeServer) -> None:
        self._server = server
        self._live: dict[int, Incoming] = {}

    def start(self, msg: dict[str, Any]) -> None:
        request_id = field_int(msg, F.ID)
        method = msg.get(F.METHOD)
        if not isinstance(method, str):
            raise FrameError("req frame needs a string method")
        if request_id in self._live:
            raise FrameError(f"request id {request_id} reused while still running")
        spec = self._server.registry.methods.get(method)
        entry = Incoming(request_id, cancellable=spec.cancellable if spec else True)
        if msg.get(F.BLOB) is True:
            entry.blob = asyncio.Queue()
            entry.blob_open = True
        self._live[request_id] = entry
        entry.task = asyncio.create_task(self._run(entry, spec, method, msg))

    async def _run(self, entry: Incoming, spec: Method | None, method: str, msg: dict[str, Any]) -> None:
        await self._server.ready.wait()
        if spec is None:
            await self._finish(entry, _res(entry.id, err=_err(E.METHOD_NOT_FOUND, f"no pipe method {method}")))
            return
        timeout_s = spec.timeout_s
        deadline_ms = msg.get(F.DEADLINE_MS)
        if isinstance(deadline_ms, int) and not isinstance(deadline_ms, bool):
            timeout_s = min(timeout_s, deadline_ms / MS_PER_S)
        blob = self._blob(entry) if entry.blob is not None else None
        ctx = CallContext(entry.id, method, msg.get(F.META), timeout_s, blob)
        params = msg.get(F.PARAMS) or {}
        outcome: dict[str, Any] | None
        try:
            async with asyncio.timeout(timeout_s):
                if spec.kind == STREAM:
                    await self._pump(entry, spec.handler(params, ctx))
                    outcome = None
                else:
                    outcome = _res(entry.id, ok=await spec.handler(params, ctx))
        except PipeError as exc:
            outcome = _res(entry.id, err=exc.to_wire())
        except TimeoutError:
            outcome = _res(entry.id, err=_err(E.TIMEOUT, f"{method} timed out after {timeout_s}s"))
        except (StreamStopped, PipeClosed):
            return
        except Exception:
            logger.exception("pipe method %s failed", method)
            outcome = _res(entry.id, err=_err(E.INTERNAL, f"{method} failed; see sidecar log"))
        await self._finish(entry, outcome)

    async def _pump(self, entry: Incoming, items: AsyncIterator[Any]) -> None:
        writer = self._server.writer
        async for item in items:
            if isinstance(item, bytes | bytearray | memoryview):
                data = bytes(item)
                for start in range(0, len(data), CHUNK_BYTES):
                    await entry.window.take()
                    await writer.send_data(encode_binary(entry.id, entry.sent, data[start : start + CHUNK_BYTES]))
                    entry.sent += 1
                continue
            await entry.window.take()
            chunk = {F.KIND: K.CHUNK, F.ID: entry.id, F.SEQ: entry.sent, F.DATA: item}
            await writer.send_data(encode_msg(chunk))
            entry.sent += 1

    async def _finish(self, entry: Incoming, outcome: dict[str, Any] | None) -> None:
        # 已被取消（已回过 res）或管道已关：不再回包。
        if self._live.pop(entry.id, None) is None:
            return
        writer = self._server.writer
        if outcome is None:
            await writer.send_data(encode_msg({F.KIND: K.END, F.ID: entry.id, F.SEQ: entry.sent}))
        elif entry.sent:
            # 发过流帧的，收尾的 res 排在它们后面。
            await writer.send_data(encode_msg(outcome))
        else:
            writer.send_ctrl(outcome)

    async def _blob(self, entry: Incoming) -> AsyncIterator[bytes]:
        assert entry.blob is not None
        credit = CreditBack(self._server.writer.send_ctrl, entry.id)
        while (data := await entry.blob.get()) is not None:
            credit.consumed_one()
            yield data

    def cancel(self, request_id: int) -> None:
        entry = self._live.get(request_id)
        if entry is None or not entry.cancellable:
            return
        del self._live[request_id]
        entry.window.close()
        if entry.task is not None:
            entry.task.cancel()
        self._server.writer.send_ctrl(_res(request_id, err=_err(E.CANCELLED, "cancelled by caller")))

    def credit(self, request_id: int, n: int) -> None:
        entry = self._live.get(request_id)
        if entry is not None:
            entry.window.add(n)

    def blob_piece(self, request_id: int, seq: int, data: bytes | None) -> None:
        """附件的一块；`data` 为 None 表示 `end`。"""
        entry = self._live.get(request_id)
        if entry is None:
            return
        if seq != entry.blob_seq:
            raise FrameError(f"request {request_id}: expected blob seq {entry.blob_seq}, got {seq}")
        entry.blob_seq += 1
        if entry.blob is None or not entry.blob_open:
            raise FrameError(f"request {request_id} sent a blob it did not declare")
        if data is None:
            entry.blob_open = False
        entry.blob.put_nowait(data)

    def close_all(self) -> None:
        for entry in self._live.values():
            entry.window.close()
            if entry.task is not None:
                entry.task.cancel()
        self._live.clear()
