"""Request/receipt correlation over the one WeCom long connection.

Every frame we send carries ``headers.req_id`` and WeCom answers it with a receipt bearing the
same id (``errcode`` 0 = accepted). Sends therefore await a future keyed by that id, resolved by
the reader loop in ``wecom_stream``. Replies reuse the *callback's* ``req_id``, and WeCom wants
those serialised — the next frame for one id only after the previous one's receipt — so each id
gets a lock for the duration of a request.

The session outlives individual sockets: the stream loop attaches a fresh socket on every
reconnect and detaches it on the way out, failing whatever was still waiting so no send hangs on
a socket that is gone.
"""

import asyncio
import json
import uuid
from typing import Protocol

from connector_app.providers.wecom_constants import ACK_TIMEOUT_S


class FrameSocket(Protocol):
    async def send(self, message: str) -> None: ...


class WecomNotConnected(ConnectionError):
    """No live socket: the long connection is down or still (re)connecting."""


class WecomRequestError(RuntimeError):
    """WeCom answered with a non-zero ``errcode``. Only the code is kept; ``errmsg`` may echo input."""

    def __init__(self, errcode: int) -> None:
        super().__init__(f"errcode={errcode}")
        self.errcode = errcode


def new_req_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


def frame_req_id(frame: dict[str, object]) -> str:
    headers = frame.get("headers")
    req_id = headers.get("req_id") if isinstance(headers, dict) else None
    return req_id if isinstance(req_id, str) else ""


class WecomSession:
    def __init__(self, *, ack_timeout: float = ACK_TIMEOUT_S) -> None:
        self._socket: FrameSocket | None = None
        self._ack_timeout = ack_timeout
        self._pending: dict[str, asyncio.Future[dict[str, object]]] = {}
        #: req_id → (lock, holders). Refcounted so the map does not grow with every callback.
        self._locks: dict[str, tuple[asyncio.Lock, int]] = {}

    @property
    def connected(self) -> bool:
        return self._socket is not None

    def attach(self, socket: FrameSocket) -> None:
        self._socket = socket

    def detach(self) -> None:
        self._socket = None
        pending, self._pending = self._pending, {}
        for future in pending.values():
            if not future.done():
                future.set_exception(WecomNotConnected())

    async def request(
        self,
        cmd: str,
        body: dict[str, object] | None,
        *,
        req_id: str | None = None,
    ) -> dict[str, object]:
        """Send one frame and return its receipt; raises on refusal, timeout or no socket."""
        key = req_id or new_req_id(cmd)
        lock = self._acquire_lock(key)
        try:
            async with lock:
                return await self._exchange(cmd, body, key)
        finally:
            self._release_lock(key)

    def resolve(self, frame: dict[str, object]) -> bool:
        """Hand a receipt to whoever awaits it. ``False`` means the frame is not a receipt."""
        future = self._pending.pop(frame_req_id(frame), None)
        if future is None:
            return False
        if not future.done():
            future.set_result(frame)
        return True

    async def _exchange(self, cmd: str, body: dict[str, object] | None, req_id: str) -> dict[str, object]:
        socket = self._socket
        if socket is None:
            raise WecomNotConnected()
        frame: dict[str, object] = {"cmd": cmd, "headers": {"req_id": req_id}}
        if body is not None:
            frame["body"] = body
        future: asyncio.Future[dict[str, object]] = asyncio.get_running_loop().create_future()
        self._pending[req_id] = future
        try:
            await socket.send(json.dumps(frame, ensure_ascii=False, separators=(",", ":")))
            receipt = await asyncio.wait_for(future, timeout=self._ack_timeout)
        finally:
            self._pending.pop(req_id, None)
        errcode = receipt.get("errcode")
        if isinstance(errcode, int) and errcode != 0:
            raise WecomRequestError(errcode)
        return receipt

    def _acquire_lock(self, key: str) -> asyncio.Lock:
        lock, holders = self._locks.get(key, (asyncio.Lock(), 0))
        self._locks[key] = (lock, holders + 1)
        return lock

    def _release_lock(self, key: str) -> None:
        lock, holders = self._locks[key]
        if holders <= 1:
            del self._locks[key]
        else:
            self._locks[key] = (lock, holders - 1)
