"""Drive the core's ASGI app in-process: no socket, no server.

The routes, guards, exception handlers and middlewares of the HTTP core run
unchanged; this module only plays the server's part of the ASGI protocol.
Every call runs in its own task created with the core's context (upstream
routing active, see :mod:`.upstream`), so clients built during the call go
through the injected transport.

Bodies come back chunk by chunk through a queue, which is what streaming
needs; the request body is sent in one piece. The client "disconnects" only
when the consumer is done or gives up, so a streaming response is never cut
short by the disconnect listener.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, field
from typing import Any, Final
from urllib.parse import unquote, urlencode

from starlette.types import ASGIApp, Message

_SERVER: Final[tuple[str, int]] = ("stabledge-mh.local", 80)
_CLIENT: Final[tuple[str, int]] = ("127.0.0.1", 0)
_END: Final = object()


class CoreCallFailedError(Exception):
    """The app raised before it started a response."""


@dataclass(slots=True)
class AsgiRequest:
    method: str
    path: str
    query: Mapping[str, str] | None = None
    headers: Mapping[str, str] = field(default_factory=dict)
    body: bytes = b""
    #: Preset ``request.state`` entries (``trace_id`` / ``request_id``).
    state: dict[str, Any] = field(default_factory=dict)

    def scope(self) -> dict[str, Any]:
        # ASGI: ``path`` is the decoded path, ``raw_path`` the bytes as sent. Routes
        # with an encoded segment (``keys/keychain%3Aqwen%2F1/test``) only match the
        # decoded form, like under a real server (P-013).
        query_string = urlencode(dict(self.query or {})).encode("ascii")
        raw_headers = [
            (name.lower().encode("latin-1"), value.encode("latin-1"))
            for name, value in self.headers.items()
        ]
        raw_headers.append((b"content-length", str(len(self.body)).encode("ascii")))
        raw_headers.append((b"host", _SERVER[0].encode("ascii")))
        return {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.3"},
            "http_version": "1.1",
            "method": self.method.upper(),
            "scheme": "http",
            "path": unquote(self.path),
            "raw_path": self.path.encode("utf-8"),
            "root_path": "",
            "query_string": query_string,
            "headers": raw_headers,
            "client": _CLIENT,
            "server": _SERVER,
            "state": dict(self.state),
            "extensions": {},
        }


class AsgiExchange:
    """One request in flight: status and headers once started, then body chunks."""

    def __init__(self, app: ASGIApp, request: AsgiRequest, context: contextvars.Context) -> None:
        self._app = app
        self._request = request
        self._context = context
        self._chunks: asyncio.Queue[object] = asyncio.Queue()
        self._started = asyncio.Event()
        self._disconnected = asyncio.Event()
        self._body_sent = False
        self._task: asyncio.Task[None] | None = None
        self.status: int = 0
        self.headers: dict[str, str] = {}

    async def _receive(self) -> Message:
        if not self._body_sent:
            self._body_sent = True
            return {"type": "http.request", "body": self._request.body, "more_body": False}
        await self._disconnected.wait()
        return {"type": "http.disconnect"}

    async def _send(self, message: Message) -> None:
        kind = message["type"]
        if kind == "http.response.start":
            self.status = int(message["status"])
            self.headers = {
                bytes(name).decode("latin-1").lower(): bytes(value).decode("latin-1")
                for name, value in message.get("headers") or []
            }
            self._started.set()
        elif kind == "http.response.body":
            chunk = message.get("body") or b""
            if chunk:
                self._chunks.put_nowait(bytes(chunk))
            if not message.get("more_body", False):
                self._chunks.put_nowait(_END)

    async def _run(self) -> None:
        try:
            await self._app(self._request.scope(), self._receive, self._send)
        finally:
            self._started.set()
            self._chunks.put_nowait(_END)

    async def start(self) -> None:
        """Run the app until it starts the response.

        :raises CoreCallFailedError: the app failed without starting a response.
        """
        loop = asyncio.get_running_loop()
        self._task = loop.create_task(self._run(), context=self._context)
        try:
            await self._started.wait()
        except BaseException:
            await self.aclose()
            raise
        if self.status == 0:
            error = (
                self._task.exception() if self._task.done() and not self._task.cancelled() else None
            )
            await self.aclose()
            raise CoreCallFailedError(str(error) if error else "the core produced no response")

    async def chunks(self, deadline: float | None = None) -> AsyncIterator[bytes]:
        """Body chunks until the response ends.

        :param deadline: ``loop.time()`` after which :class:`TimeoutError` is raised.
        """
        loop = asyncio.get_running_loop()
        while True:
            if deadline is None:
                item = await self._chunks.get()
            else:
                remaining = deadline - loop.time()
                if remaining <= 0:
                    raise TimeoutError
                item = await asyncio.wait_for(self._chunks.get(), remaining)
            if item is _END:
                return
            assert isinstance(item, bytes)
            yield item

    async def read(self, deadline: float | None = None) -> bytes:
        parts = [chunk async for chunk in self.chunks(deadline)]
        return b"".join(parts)

    async def aclose(self) -> None:
        """Tell the app the client is gone and wait for it to wind down."""
        self._disconnected.set()
        task, self._task = self._task, None
        if task is None:
            return
        if not task.done():
            task.cancel()
        with contextlib.suppress(BaseException):
            await task


__all__ = ["AsgiExchange", "AsgiRequest", "CoreCallFailedError"]
