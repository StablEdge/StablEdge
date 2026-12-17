"""管道上的 `http` 方法：把宿主转来的 HTTP 请求交给现有 FastAPI 的 ASGI 入口（对齐稿 v0.1 §2.2 第一段）。

    lifespan = AsgiLifespan(app)
    await lifespan.startup()
    register_asgi(registry, app, lifespan.state)

- 请求：`params = {method, path, query, headers}`，请求体走附件二进制（`ctx.blob`）。
- 回包：先 `{status, headers}` 一块，再把响应体原样按二进制发（SSE 每段一块），最后 `end`。和
  `net.upstream` 同形。应用发响应头之前就抛异常时回 `PIPE_INTERNAL`（堆栈只进日志）。
- 宿主 `cancel`（或空闲超时、管道断）时取消应用的 Task，正好落到现有的 `CancelledError` 清理路径上；
  响应正常发完的，应用的收尾（如 BackgroundTasks）照常跑完，不取消。
- scope 带扩展标记 [`PIPE_SCOPE_EXTENSION`]：只有经管道进来的请求才有，HTTP 客户端伪造不了。
  标记里的 `internal` 表示宿主自己发的（不是替前端代发），鉴权据此识别（见 `app.api.transport`）。
- `path` 是百分号编码的原文（同 HTTP 报文），scope 的 `path` 是解码后的，同 uvicorn。

本模块不 import starlette/fastapi，可以在重型 import 之前加载。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable, MutableMapping
from typing import Any, Final
from urllib.parse import unquote

from .registry import STREAM, CallContext, PipeError, Registry
from .spec import HTTP_MAX_CALL_S, E, H, M

logger = logging.getLogger(__name__)

Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
AsgiApp = Callable[[MutableMapping[str, Any], Receive, Send], Awaitable[None]]

PIPE_SCOPE_EXTENSION: Final = "stabledge.pipe"
ASGI_VERSION: Final = {"version": "3.0", "spec_version": "2.3"}
_HTTP_VERSION: Final = "1.1"
_SCHEME: Final = "http"
_HEADER_ENCODING: Final = "latin-1"
_START: Final = "http.response.start"
_BODY: Final = "http.response.body"
_REQUEST: Final = "http.request"
_DISCONNECT: Final = "http.disconnect"

# 响应正常发完、还在跑收尾的应用 Task；留引用免得被回收。
_finishing: set[asyncio.Task[None]] = set()


def _encode(value: Any, what: str) -> bytes:
    if not isinstance(value, str):
        raise PipeError(E.PROTOCOL_ERROR, f"http {what} must be a string")
    try:
        return value.encode(_HEADER_ENCODING)
    except UnicodeEncodeError as exc:
        raise PipeError(E.PROTOCOL_ERROR, f"http {what} is not latin-1") from exc


def _scope(params: dict[str, Any], state: dict[str, Any]) -> dict[str, Any]:
    method, path = params.get(H.METHOD), params.get(H.PATH)
    if not isinstance(method, str) or not isinstance(path, str) or not path.startswith("/"):
        raise PipeError(E.PROTOCOL_ERROR, "http needs a method and a path starting with /")
    headers = []
    for pair in params.get(H.HEADERS) or ():
        if not isinstance(pair, list) or len(pair) != 2:
            raise PipeError(E.PROTOCOL_ERROR, "http headers must be [name, value] pairs")
        headers.append((_encode(pair[0], "header name").lower(), _encode(pair[1], "header value")))
    raw_path = _encode(path, "path")
    return {
        "type": "http",
        "asgi": dict(ASGI_VERSION),
        "http_version": _HTTP_VERSION,
        "method": method.upper(),
        "scheme": _SCHEME,
        "path": unquote(path),
        "raw_path": raw_path,
        "query_string": _encode(params.get(H.QUERY) or "", "query"),
        "root_path": "",
        "headers": headers,
        "client": None,
        "server": None,
        "extensions": {PIPE_SCOPE_EXTENSION: {H.INTERNAL: params.get(H.INTERNAL) is True}},
        "state": dict(state),
    }


def _receiver(blob: AsyncIterator[bytes] | None, gone: asyncio.Event) -> Receive:
    pieces = blob
    finished = False

    async def receive() -> Message:
        nonlocal finished
        if pieces is not None and not finished:
            try:
                data = await anext(pieces)
            except StopAsyncIteration:
                finished = True
                return {"type": _REQUEST, "body": b"", "more_body": False}
            return {"type": _REQUEST, "body": data, "more_body": True}
        if not finished:
            finished = True
            return {"type": _REQUEST, "body": b"", "more_body": False}
        # 请求体读完以后再 receive 就是等断开。
        await gone.wait()
        return {"type": _DISCONNECT}

    return receive


async def _next_message(outbox: asyncio.Queue[Message], app_task: asyncio.Task[None]) -> Message | None:
    """应用发的下一条消息；应用已结束且没有剩余消息时返回 None。"""
    if not outbox.empty():
        return outbox.get_nowait()
    getter = asyncio.ensure_future(outbox.get())
    try:
        await asyncio.wait({getter, app_task}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        if not getter.done():
            getter.cancel()
    if getter.done() and not getter.cancelled():
        return getter.result()
    return None


def _head(message: Message) -> dict[str, Any]:
    headers = [[k.decode(_HEADER_ENCODING), v.decode(_HEADER_ENCODING)] for k, v in message.get("headers", ())]
    return {H.STATUS: int(message["status"]), H.HEADERS: headers}


def _let_finish(app_task: asyncio.Task[None]) -> None:
    if app_task.done():
        return
    _finishing.add(app_task)
    app_task.add_done_callback(_finishing.discard)


def _app_failure(app_task: asyncio.Task[None], started: bool) -> None:
    """应用已结束：发响应头之前抛的异常往上抛（回 `PIPE_INTERNAL`），之后的只记日志。"""
    if not app_task.done() or app_task.cancelled() or app_task.exception() is None:
        return
    exc = app_task.exception()
    if not started:
        raise exc  # type: ignore[misc]
    logger.error("sidecar pipe: asgi app failed after the response started", exc_info=exc)


def asgi_handler(app: AsgiApp, state: dict[str, Any]):
    async def handle(params: dict[str, Any], ctx: CallContext) -> AsyncIterator[Any]:
        scope = _scope(params, state)
        gone = asyncio.Event()
        # 容量 1：宿主那边窗口满了，应用的 `send` 就跟着等，背压一路传到生成方。
        outbox: asyncio.Queue[Message] = asyncio.Queue(maxsize=1)
        app_task = asyncio.create_task(app(scope, _receiver(ctx.blob, gone), outbox.put))
        started = complete = False
        try:
            while (message := await _next_message(outbox, app_task)) is not None:
                if message["type"] == _START:
                    started = True
                    yield _head(message)
                elif message["type"] == _BODY and started:
                    if body := message.get("body", b""):
                        yield bytes(body)
                    if not message.get("more_body", False):
                        complete = True
                        break
            _app_failure(app_task, started)
            if not started:
                raise PipeError(E.INTERNAL, f"{scope['path']} returned without a response")
        finally:
            gone.set()
            if complete:
                _let_finish(app_task)
            elif not app_task.done():
                app_task.cancel()

    return handle


def register_asgi(registry: Registry, app: AsgiApp, state: dict[str, Any] | None = None) -> None:
    """把 `app` 登记成管道方法 `http`。超时上限只兜底，实际由宿主的 `deadline_ms` 和 `cancel` 管。"""
    registry.register(M.HTTP, asgi_handler(app, state or {}), kind=STREAM, timeout_s=HTTP_MAX_CALL_S)
