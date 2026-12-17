"""QQ Bot WebSocket gateway listener: Hello → Identify / Resume → dispatch, with heartbeats.

Flow (official "使用 WebSocket 接入"): ``GET /gateway`` names the wss URL; the server opens
with op 10 Hello carrying ``heartbeat_interval`` (ms); we answer op 2 Identify, or op 6 Resume
when an earlier session can be continued; READY hands back ``session_id``. Every dispatch
(op 0) carries a sequence ``s`` that the heartbeat (op 1) and a later Resume echo back, so a
reconnect replays what was missed instead of losing it. Op 7 asks us to reconnect (resume),
op 9 says the session is gone (identify afresh).

Failures are split by cause so the Host can tell the user what to do: a refused credential
is ``CHANNEL_PROVIDER_QQ_AUTH`` (fix the AppID / AppSecret), anything network-shaped is
``CHANNEL_PROVIDER_TRANSPORT_FAILED``. Reconnects back off exponentially so a dead network
or a revoked bot cannot hammer QQ.
"""

import asyncio
import json
import sys
from dataclasses import dataclass

from connector_app.inbound import Degrade, Forward, Recover, Sleep, SocketFactory, StreamSocket, connect_websocket
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.qq_api import ERROR_AUTH, QQApi, QQAuthError
from connector_app.providers.qq_message import MESSAGE_EVENTS

OP_DISPATCH = 0
OP_HEARTBEAT = 1
OP_IDENTIFY = 2
OP_RESUME = 6
OP_RECONNECT = 7
OP_INVALID_SESSION = 9
OP_HELLO = 10
OP_HEARTBEAT_ACK = 11

EVENT_READY = "READY"
EVENT_RESUMED = "RESUMED"

#: Group @ and C2C messages (1<<25) plus guild-channel @ messages (1<<30). Subscribing to an
#: intent the bot lacks makes QQ drop the connection, so this stays at what we consume.
INTENT_PUBLIC_MESSAGES = 1 << 25
INTENT_PUBLIC_GUILD_MESSAGES = 1 << 30
DEFAULT_INTENTS = INTENT_PUBLIC_MESSAGES | INTENT_PUBLIC_GUILD_MESSAGES
SHARD = (0, 1)

BACKOFF_BASE_S = 1.0
BACKOFF_FACTOR = 2.0
BACKOFF_MAX_S = 60.0
#: A refused credential will not fix itself; retry slowly until the user edits it.
AUTH_RETRY_PAUSE_S = 300.0
#: Close codes meaning "this token is no good" (4004) — reported as an auth failure.
AUTH_CLOSE_CODES = frozenset({4004})
#: Close codes after which the session cannot be resumed (invalid session / seq).
RESET_CLOSE_CODES = frozenset({4006, 4007, 4009})
MS_PER_S = 1000.0
ERROR_TRANSPORT = "CHANNEL_PROVIDER_TRANSPORT_FAILED"
ERROR_UNAVAILABLE = "CHANNEL_PROVIDER_UNAVAILABLE"
LOG_PREFIX = "[QQ]"


@dataclass
class GatewaySession:
    session_id: str = ""
    seq: int | None = None

    def reset(self) -> None:
        self.session_id = ""
        self.seq = None


def backoff_seconds(failures: int) -> float:
    """1s, 2s, 4s … capped at :data:`BACKOFF_MAX_S`; ``failures`` counts from 1."""
    return min(BACKOFF_BASE_S * BACKOFF_FACTOR ** max(failures - 1, 0), BACKOFF_MAX_S)


def _decode(raw: str | bytes) -> dict[str, object]:
    try:
        frame = json.loads(raw.decode() if isinstance(raw, bytes) else raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return {}
    return frame if isinstance(frame, dict) else {}


def _close_code(error: BaseException) -> int | None:
    received = getattr(error, "rcvd", None)
    code = getattr(received, "code", None)
    return code if isinstance(code, int) else None


def _log(message: str) -> None:
    print(f"{LOG_PREFIX} {message}", file=sys.stderr, flush=True)


async def _send(socket: StreamSocket, op: int, data: object) -> None:
    await socket.send(json.dumps({"op": op, "d": data}, separators=(",", ":")))


async def _heartbeat(socket: StreamSocket, interval_s: float, session: GatewaySession) -> None:
    while True:
        await asyncio.sleep(interval_s)
        await _send(socket, OP_HEARTBEAT, session.seq)


async def _handshake(socket: StreamSocket, api: QQApi, session: GatewaySession, intents: int) -> float:
    hello = _decode(await socket.recv())
    data = hello.get("d")
    interval = data.get("heartbeat_interval") if isinstance(data, dict) else None
    if hello.get("op") != OP_HELLO or not isinstance(interval, (int, float)) or interval <= 0:
        raise ProviderPayloadError(ERROR_UNAVAILABLE)
    token = await api.identify_token()
    if session.session_id:
        await _send(socket, OP_RESUME, {"token": token, "session_id": session.session_id, "seq": session.seq or 0})
    else:
        await _send(socket, OP_IDENTIFY, {"token": token, "intents": intents, "shard": list(SHARD)})
    return float(interval) / MS_PER_S


def _no_recover() -> None:
    return None


async def _pump(
    socket: StreamSocket,
    session: GatewaySession,
    forward: Forward,
    stopping: asyncio.Event,
    on_ready: Recover = _no_recover,
) -> None:
    """Read frames until the server asks for a reconnect, the session dies, or we stop.

    ``on_ready`` fires on READY / RESUMED: the session is live, so a degraded spell is over.
    """
    while not stopping.is_set():
        frame = _decode(await socket.recv())
        op = frame.get("op")
        seq = frame.get("s")
        if isinstance(seq, int):
            session.seq = seq
        if op == OP_RECONNECT:
            return
        if op == OP_INVALID_SESSION:
            session.reset()
            return
        if op != OP_DISPATCH:
            continue
        event_type = frame.get("t")
        data = frame.get("d")
        if event_type == EVENT_RESUMED:
            on_ready()
        if event_type == EVENT_READY and isinstance(data, dict):
            session_id = data.get("session_id")
            session.session_id = session_id if isinstance(session_id, str) else ""
            _log("gateway session ready")
            on_ready()
        elif event_type in MESSAGE_EVENTS and isinstance(data, dict):
            forward({"t": event_type, "d": data})


async def stream_qq(
    api: QQApi,
    *,
    forward: Forward,
    degrade: Degrade,
    sleep: Sleep,
    stopping: asyncio.Event,
    connect: SocketFactory | None = None,
    intents: int = DEFAULT_INTENTS,
    recover: Recover = _no_recover,
) -> None:
    open_socket = connect or connect_websocket
    session = GatewaySession()
    failures = 0
    degraded = False

    def report(code: str) -> None:
        nonlocal degraded
        degraded = True
        degrade(code)

    def ready() -> None:
        nonlocal degraded
        if degraded:
            degraded = False
            recover()

    while not stopping.is_set():
        socket: StreamSocket | None = None
        beat: asyncio.Task[None] | None = None
        pause = 0.0
        try:
            socket = await open_socket(await api.gateway_url())
            interval = await _handshake(socket, api, session, intents)
            beat = asyncio.create_task(_heartbeat(socket, interval, session))
            await _pump(socket, session, forward, stopping, ready)
            failures = 0
            pause = BACKOFF_BASE_S
        except QQAuthError:
            _log("credential refused")
            report(ERROR_AUTH)
            pause = AUTH_RETRY_PAUSE_S
        except ProviderPayloadError:
            failures += 1
            report(ERROR_UNAVAILABLE)
            pause = backoff_seconds(failures)
        except Exception as error:
            code = _close_code(error)
            if code in RESET_CLOSE_CODES:
                session.reset()
            if code in AUTH_CLOSE_CODES:
                api.invalidate_token()
                report(ERROR_AUTH)
                pause = AUTH_RETRY_PAUSE_S
            else:
                # Class name only: the URL and frames may carry session material.
                _log(f"gateway transport failed: {type(error).__name__}")
                failures += 1
                report(ERROR_TRANSPORT)
                pause = backoff_seconds(failures)
        finally:
            if beat is not None:
                beat.cancel()
            if socket is not None:
                try:
                    await socket.close()
                except Exception:
                    pass
        if not stopping.is_set():
            await sleep(pause)
