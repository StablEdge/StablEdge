"""Discord Gateway client: identify, heartbeat, resume — on plain ``websockets``, no SDK.

The protocol is small enough that discord.py would cost more than it saves (a large
dependency, its own event loop expectations, and a second HTTP stack beside httpx). What we
need from it is exactly:

* **Hello → Identify / Resume.** A dropped connection resumes the session (op 6 on the
  ``resume_gateway_url`` with the last sequence) so messages sent while we were away are
  replayed; only when Discord says the session is gone do we identify afresh.
* **Heartbeat with zombie detection.** Beat every ``heartbeat_interval`` (first one jittered);
  if the previous beat was never ACKed the connection is a zombie — close and resume, rather
  than sit on a socket that will never deliver again.
* **Close codes decide what happens next** (see :func:`classify_close`): a bad token or a
  missing privileged intent is reported, not retried in a tight loop.
* **Exponential backoff** between attempts, reset after a successful READY / RESUMED.

Only ``MESSAGE_CREATE`` leaves this module; everything else is session bookkeeping.
"""

import asyncio
import json
import random
import sys
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Protocol

from connector_app import net_proxy
from connector_app.providers.discord_protocol import (
    AUTH_RETRY_SECONDS,
    BASE_INTENTS,
    ERROR_AUTH,
    ERROR_INTENT,
    ERROR_NETWORK,
    ERROR_TRANSPORT,
    ERROR_UNAVAILABLE,
    EVENT_MESSAGE_CREATE,
    EVENT_READY,
    EVENT_RESUMED,
    FULL_INTENTS,
    GATEWAY_BOT_PATH,
    GATEWAY_QUERY,
    INVALID_SESSION_MAX_SECONDS,
    INVALID_SESSION_MIN_SECONDS,
    MAX_FRAME_BYTES,
    OP_DISPATCH,
    OP_HEARTBEAT,
    OP_HEARTBEAT_ACK,
    OP_HELLO,
    OP_IDENTIFY,
    OP_INVALID_SESSION,
    OP_RECONNECT,
    OP_RESUME,
    RESUMABLE_CLOSE_CODE,
    CloseAction,
    backoff_seconds,
    classify_close,
    close_code,
)
from connector_app.providers.discord_rest import STATUS_UNAUTHORIZED, DiscordRest


class GatewaySocket(Protocol):
    """What the loop needs from a websocket; ``websockets`` connections satisfy it."""

    async def send(self, message: str) -> None: ...

    async def recv(self) -> str | bytes: ...

    async def close(self, code: int = ...) -> None: ...


Connect = Callable[[str], Awaitable[GatewaySocket]]
Sleep = Callable[[float], Awaitable[None]]


class GatewayAuthError(Exception):
    """Discord refused the bot token (HTTP 401 or close 4004)."""


class GatewayClosed(Exception):
    def __init__(self, code: int | None) -> None:
        super().__init__(f"gateway closed: {code}")
        self.code = code


@dataclass
class GatewayState:
    intents: int = FULL_INTENTS
    gateway_url: str = ""
    session_id: str = ""
    resume_url: str = ""
    seq: int | None = None
    bot_user_id: str = ""
    heartbeat_acked: bool = True
    #: Set on READY / RESUMED; the reconnect loop uses it to reset its backoff.
    healthy: bool = False
    #: Codes already reported, so a flapping link does not flood the Host with frames.
    reported: set[str] = field(default_factory=set)

    def resumable(self) -> bool:
        return bool(self.session_id and self.resume_url and self.seq is not None)

    def forget_session(self) -> None:
        self.session_id = ""
        self.resume_url = ""
        self.seq = None


@dataclass
class GatewayHooks:
    forward: Callable[[dict[str, object]], None]
    degrade: Callable[[str], None]
    on_ready: Callable[[str], None]
    sleep: Sleep
    stopping: asyncio.Event
    rand: Callable[[], float] = random.random
    #: "Reachable again": fires on READY / RESUMED after a reported failure (clears it on the Host).
    recover: Callable[[], None] = lambda: None


async def run_gateway(
    token: str, rest: DiscordRest, connect: Connect, hooks: GatewayHooks, state: GatewayState
) -> None:
    attempt = 0
    while not hooks.stopping.is_set():
        try:
            if not state.gateway_url:
                state.gateway_url = await fetch_gateway_url(rest)
            base = state.resume_url if state.resumable() else state.gateway_url
            socket = await connect(f"{base.rstrip('/')}{GATEWAY_QUERY}")
            try:
                await run_session(socket, token, hooks, state)
            finally:
                await _close_quietly(socket)
            attempt = 0 if _take_healthy(state) else attempt
            continue
        except GatewayAuthError:
            _report(hooks, state, ERROR_AUTH)
            await hooks.sleep(AUTH_RETRY_SECONDS)
            continue
        except GatewayClosed as closed:
            action = classify_close(closed.code)
            if action is CloseAction.AUTH_FAILED:
                _report(hooks, state, ERROR_AUTH)
                await hooks.sleep(AUTH_RETRY_SECONDS)
                continue
            if action is CloseAction.INTENT_MISSING:
                # Keep working on @mentions and DMs (their content arrives without the
                # privileged intent) and tell the user what they are missing.
                _report(hooks, state, ERROR_INTENT)
                state.intents = BASE_INTENTS
                state.forget_session()
            elif action is CloseAction.REIDENTIFY:
                state.forget_session()
            elif action is CloseAction.FATAL:
                _report(hooks, state, ERROR_UNAVAILABLE)
                state.forget_session()
        except Exception as error:
            code = ERROR_NETWORK if net_proxy.is_network_error(error) else ERROR_TRANSPORT
            _trace(f"connection failed: {type(error).__name__}")
            _report(hooks, state, code)
            if code == ERROR_TRANSPORT:
                state.gateway_url = ""
        attempt = 0 if _take_healthy(state) else attempt
        await hooks.sleep(backoff_seconds(attempt, hooks.rand))
        attempt += 1


def _take_healthy(state: GatewayState) -> bool:
    healthy, state.healthy = state.healthy, False
    return healthy


async def fetch_gateway_url(rest: DiscordRest) -> str:
    """``GET /gateway/bot``: doubles as the token check, so 401 is told apart from no network."""
    response = await rest.call("GET", GATEWAY_BOT_PATH)
    if response.status == STATUS_UNAUTHORIZED:
        raise GatewayAuthError()
    url = response.body.get("url")
    if not (200 <= response.status < 300) or not isinstance(url, str) or not url.startswith("wss://"):
        raise GatewayClosed(None)
    return url


async def run_session(socket: GatewaySocket, token: str, hooks: GatewayHooks, state: GatewayState) -> None:
    """Drive one connection until it ends: by exception, or by op 7 / op 9 (return)."""
    hello = await _recv(socket)
    if hello.get("op") != OP_HELLO:
        raise GatewayClosed(None)
    data = hello.get("d")
    interval_ms = data.get("heartbeat_interval") if isinstance(data, dict) else None
    if not isinstance(interval_ms, int | float) or interval_ms <= 0:
        raise GatewayClosed(None)
    state.heartbeat_acked = True
    await socket.send(json.dumps(_resume(token, state) if state.resumable() else _identify(token, state)))
    heartbeat = asyncio.create_task(_heartbeat(socket, state, interval_ms / 1000, hooks.rand))
    try:
        while True:
            frame = await _recv(socket)
            op = frame.get("op")
            if op == OP_HEARTBEAT_ACK:
                state.heartbeat_acked = True
            elif op == OP_HEARTBEAT:
                await socket.send(json.dumps({"op": OP_HEARTBEAT, "d": state.seq}))
            elif op == OP_RECONNECT:
                return
            elif op == OP_INVALID_SESSION:
                if frame.get("d") is not True:
                    state.forget_session()
                    span = INVALID_SESSION_MAX_SECONDS - INVALID_SESSION_MIN_SECONDS
                    await hooks.sleep(INVALID_SESSION_MIN_SECONDS + span * hooks.rand())
                return
            elif op == OP_DISPATCH:
                _dispatch(frame, hooks, state)
    finally:
        heartbeat.cancel()


def _dispatch(frame: dict[str, object], hooks: GatewayHooks, state: GatewayState) -> None:
    seq = frame.get("s")
    if isinstance(seq, int):
        state.seq = seq
    name = frame.get("t")
    data = frame.get("d")
    if not isinstance(data, dict):
        return
    if name in (EVENT_READY, EVENT_RESUMED):
        state.healthy = True
        if state.reported:
            hooks.recover()
        state.reported.clear()
    if name == EVENT_READY:
        session_id = data.get("session_id")
        resume_url = data.get("resume_gateway_url")
        user = data.get("user")
        state.session_id = session_id if isinstance(session_id, str) else ""
        state.resume_url = resume_url if isinstance(resume_url, str) else ""
        user_id = user.get("id") if isinstance(user, dict) else None
        if isinstance(user_id, str):
            state.bot_user_id = user_id
            hooks.on_ready(user_id)
        _trace("session ready")
    elif name == EVENT_RESUMED:
        _trace("session resumed")
    elif name == EVENT_MESSAGE_CREATE:
        hooks.forward(data)


async def _heartbeat(socket: GatewaySocket, state: GatewayState, interval: float, rand: Callable[[], float]) -> None:
    await asyncio.sleep(interval * rand())
    while True:
        if not state.heartbeat_acked:
            # Zombie connection: closing makes the pending recv fail, and the loop resumes.
            _trace("heartbeat not acknowledged; reconnecting")
            await _close_quietly(socket)
            return
        state.heartbeat_acked = False
        await socket.send(json.dumps({"op": OP_HEARTBEAT, "d": state.seq}))
        await asyncio.sleep(interval)


def _identify(token: str, state: GatewayState) -> dict[str, object]:
    return {
        "op": OP_IDENTIFY,
        "d": {
            "token": token,
            "intents": state.intents,
            "properties": {"os": sys.platform, "browser": "stabledge", "device": "stabledge"},
        },
    }


def _resume(token: str, state: GatewayState) -> dict[str, object]:
    return {"op": OP_RESUME, "d": {"token": token, "session_id": state.session_id, "seq": state.seq}}


async def _recv(socket: GatewaySocket) -> dict[str, object]:
    try:
        raw = await socket.recv()
    except Exception as error:
        code = close_code(error)
        if code is None:
            raise
        raise GatewayClosed(code) from error
    text = raw.decode() if isinstance(raw, bytes) else raw
    try:
        frame = json.loads(text)
    except json.JSONDecodeError:
        return {}
    return frame if isinstance(frame, dict) else {}


def _report(hooks: GatewayHooks, state: GatewayState, code: str) -> None:
    if code in state.reported:
        return
    state.reported.add(code)
    hooks.degrade(code)


async def _close_quietly(socket: GatewaySocket) -> None:
    try:
        await socket.close(code=RESUMABLE_CLOSE_CODE)
    except Exception:
        # Already-dead sockets are the normal case here; reconnecting is what matters.
        pass


def websocket_connector(proxy_url: str | None) -> Connect:
    """Socket factory honouring the account's proxy (explicit, else the system's).

    ``ping_interval=None``: Discord's own heartbeat (with the zombie check) is the liveness
    signal; a second ping layer would only add a competing opinion.
    """

    async def connect(url: str) -> GatewaySocket:
        socket = await net_proxy.open_websocket(url, proxy_url, max_size=MAX_FRAME_BYTES, ping_interval=None)
        return socket  # type: ignore[return-value]

    return connect


def _trace(message: str) -> None:
    # stderr only: stdout is the frame stream. Never the token, never message content.
    print(f"[Discord] {message}", file=sys.stderr, flush=True)
