"""sidecar 侧的管道会话（对齐稿 v0.1 §1、§4.2）。

    server = PipeServer(reader, sink, sidecar_version=__version__)
    await server.serve(warmup=heavy_imports)     # 管道断开后返回

1. 先发 `hello`（在重型 import 之前，宿主据此确认协议版本）。
2. 跑 `warmup`（重型 import、app 构建），再跑各组件 start（见 `components`），然后发 `ready`。
   `hello` 之后到的请求先排队，`ready` 后再处理。
3. 读循环：按 `kind` 和 id 奇偶分流；`ping` 直接回 `pong`。读到 EOF 或协议错误就结束会话，
   在途请求全部取消。宿主读到我们关管道，或进程退出，就知道 sidecar 不在了。

sidecar 发起、宿主处理的调用（`net.upstream` 等）用 `server.call(...)` / `server.request(...)`，见 `calls`。
奇数 id 的 `res`/`chunk`/`end`/二进制、以及奇数 id 的 `credit`（加到附件上传窗口）都交给它。

会话进行中 `current()` 返回它，给不方便传引用的调用方（如出口 `UpstreamTransport`）用。

正式入口在重型 import 之前就用 `write_hello` 同步发了 `hello`，构造时传 `announce_hello=False`。
宿主发来的通知（如 `shutdown`）按名交给 `notes` 里的回调；`stop()` 让 `serve` 收尾返回。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
from collections.abc import Awaitable, Callable, Iterable, Mapping
from typing import Any

from .calls import Blob, Call, Calls
from .components import start_components
from .flow import FrameWriter, Sink
from .frames import Binary, Frame, FrameError, PipeClosed, encode_msg, field_int, read_frame
from .registry import DEFAULT_REGISTRY, Registry
from .requests import Requests
from .spec import COMPONENT_START_TIMEOUT_S, HOST_PARITY, ID_STEP, PROTOCOL_VERSION, F, K, M

logger = logging.getLogger(__name__)

_current: PipeServer | None = None


def current() -> PipeServer | None:
    """正在跑的会话；不在管道模式下或会话已结束时为 None。"""
    return _current


def hello_message(sidecar_version: str, features: Iterable[str]) -> dict[str, Any]:
    return {
        F.KIND: K.HELLO,
        F.PROTOCOL_VERSION: PROTOCOL_VERSION,
        F.PID: os.getpid(),
        F.SIDECAR_VERSION: sidecar_version,
        F.FEATURES: list(features),
    }


def write_hello(fd: int, sidecar_version: str = "", features: Iterable[str] = ()) -> None:
    """在事件循环起来之前同步写出 `hello`（宿主据此解除握手第一段，对齐稿 §4.2 第 2 条）。"""
    view = memoryview(encode_msg(hello_message(sidecar_version, features)))
    while view:
        view = view[os.write(fd, view) :]


class PipeServer:
    def __init__(
        self,
        reader: asyncio.StreamReader,
        sink: Sink,
        registry: Registry = DEFAULT_REGISTRY,
        *,
        sidecar_version: str = "",
        features: Iterable[str] = (),
        component_timeout_s: float = COMPONENT_START_TIMEOUT_S,
        announce_hello: bool = True,
        notes: Mapping[str, Callable[[Any], None]] | None = None,
    ) -> None:
        self._reader = reader
        self.writer = FrameWriter(sink)
        self.registry = registry
        self.ready = asyncio.Event()
        self._requests = Requests(self)
        self._calls = Calls(self.writer)
        self._hello = hello_message(sidecar_version, features) if announce_hello else None
        self._notes = dict(notes or {})
        self._component_timeout_s = component_timeout_s
        self._starting: set[asyncio.Task[Any]] = set()
        self._stopping = asyncio.Event()

    def stop(self) -> None:
        """结束会话：`serve` 取消在途请求、写完已排队的帧后返回。"""
        self._stopping.set()

    def call(
        self,
        method: str,
        params: Any = None,
        *,
        meta: dict[str, Any] | None = None,
        deadline_ms: int | None = None,
        blob: Blob | None = None,
    ) -> Call:
        """发起一个由宿主处理的调用；`async with` 时才发出 `req`。"""
        msg: dict[str, Any] = {F.METHOD: method, F.PARAMS: params}
        if meta is not None:
            msg[F.META] = meta
        if deadline_ms is not None:
            msg[F.DEADLINE_MS] = deadline_ms
        return Call(self._calls, self.writer, msg, blob)

    async def request(self, method: str, params: Any = None, **kwargs: Any) -> Any:
        """一元调用：返回 `ok`，`err` 抛 `PipeError`。"""
        async with self.call(method, params, **kwargs) as call:
            return await call.value()

    async def serve(self, warmup: Callable[[], Awaitable[None]] | None = None) -> None:
        global _current
        _current = self
        writer_task = asyncio.create_task(self.writer.run())
        if self._hello is not None:
            self.writer.send_ctrl(self._hello)
        reader_task = asyncio.create_task(self._read_loop())
        stop_task = asyncio.create_task(self._stopping.wait())
        try:
            if warmup is not None:
                await warmup()
            components, self._starting = await start_components(
                self.registry.components, self._component_timeout_s, self.writer.send_ctrl
            )
            self.writer.send_ctrl({F.KIND: K.READY, F.COMPONENTS: components})
            self.ready.set()
            await asyncio.wait({reader_task, writer_task, stop_task}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            if _current is self:
                _current = None
            stop_task.cancel()
            reader_task.cancel()
            self._requests.close_all()
            self._calls.close_all()
            for task in self._starting:
                task.cancel()
            self.writer.close()
            with contextlib.suppress(asyncio.CancelledError):
                await reader_task
            try:
                await writer_task
            except OSError as exc:
                logger.warning("sidecar pipe: write side failed: %s", exc)

    async def _read_loop(self) -> None:
        try:
            while True:
                self._route(await read_frame(self._reader))
        except PipeClosed:
            logger.info("sidecar pipe: host closed the pipe")
        except FrameError as exc:
            logger.error("sidecar pipe: protocol error, closing: %s", exc)

    @staticmethod
    def _from_host(request_id: int) -> bool:
        return request_id % ID_STEP == HOST_PARITY

    def _expect_host_id(self, msg: dict[str, Any]) -> int:
        request_id = field_int(msg, F.ID)
        if not self._from_host(request_id):
            raise FrameError(f"{msg[F.KIND]} frame with id {request_id} of the wrong parity")
        return request_id

    def _route(self, frame: Frame) -> None:
        if isinstance(frame, Binary):
            if self._from_host(frame.id):
                self._requests.blob_piece(frame.id, frame.seq, frame.data)
            else:
                self._calls.binary(frame)
            return
        kind = frame[F.KIND]
        if kind == K.REQ:
            self._expect_host_id(frame)
            self._requests.start(frame)
        elif kind == K.CANCEL:
            self._requests.cancel(self._expect_host_id(frame))
        elif kind == K.CREDIT:
            request_id = field_int(frame, F.ID)
            target = self._requests if self._from_host(request_id) else self._calls
            target.credit(request_id, field_int(frame, F.N))
        elif kind == K.END:
            request_id = field_int(frame, F.ID)
            if self._from_host(request_id):
                self._requests.blob_piece(request_id, field_int(frame, F.SEQ), None)
            else:
                self._calls.end(frame)
        elif kind == K.CHUNK:
            if self._from_host(field_int(frame, F.ID)):
                raise FrameError("json chunk inside a request blob")
            self._calls.chunk(frame)
        elif kind == K.RES:
            if self._from_host(field_int(frame, F.ID)):
                raise FrameError("res for a host-owned id")
            self._calls.res(frame)
        elif kind == K.NOTE:
            self._on_note(frame)
        elif kind not in (K.HELLO, K.READY):
            raise FrameError(f"unknown kind {kind!r}")

    def _on_note(self, frame: dict[str, Any]) -> None:
        method = frame.get(F.METHOD)
        if method == M.PING:
            self.writer.send_ctrl({F.KIND: K.NOTE, F.METHOD: M.PONG, F.PARAMS: None})
            return
        handler = self._notes.get(method) if isinstance(method, str) else None
        if handler is None:
            logger.debug("sidecar pipe: unhandled note %r", method)
            return
        handler(frame.get(F.PARAMS))
