"""Slack Socket Mode loop: dial out, ack every envelope, reconnect on ``disconnect``.

Socket Mode is what lets a desktop install be a Slack bot without a public URL. Its contract:

* ``apps.connections.open`` (app-level token) hands out a single-use ``wss://`` URL;
* every envelope carrying an ``envelope_id`` must be acked with ``{"envelope_id": ...}``
  within a few seconds, or Slack redelivers it and eventually drops the connection;
* Slack rotates connections on its own by sending ``{"type": "disconnect"}`` — that is a
  normal reconnect, not a failure, so it does not grow the backoff.

Failures are reported with the generic codes from :mod:`.slack_api`, and the two a
user can act on are kept apart: a refused token (``CHANNEL_PROVIDER_AUTH_FAILED``) waits a
long time before retrying because only a new token fixes it; an unreachable network
(``CHANNEL_PROVIDER_NETWORK_UNREACHABLE``, "check your proxy") backs off exponentially.
"""

import asyncio
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol, cast

from connector_app import net_proxy
from connector_app.providers import slack_api
from connector_app.providers.slack import SlackAdapter

ENVELOPE_ID = "envelope_id"
TYPE_HELLO = "hello"
TYPE_DISCONNECT = "disconnect"
TYPE_EVENTS_API = "events_api"
EVENT_CALLBACK = "event_callback"


@dataclass(frozen=True)
class Backoff:
    """Exponential reconnect delays; reset after every successful ``hello``."""

    initial_seconds: float = 1.0
    factor: float = 2.0
    max_seconds: float = 60.0
    #: A refused credential will keep being refused; retrying it often only gets us throttled.
    auth_pause_seconds: float = 15 * 60.0

    def delay(self, failures: int) -> float:
        return min(self.initial_seconds * self.factor ** max(failures - 1, 0), self.max_seconds)


DEFAULT_BACKOFF = Backoff()


class SocketLike(Protocol):
    async def send(self, message: str) -> None: ...

    async def recv(self) -> str | bytes: ...

    async def close(self) -> None: ...


Connect = Callable[[str], Awaitable[SocketLike]]
Forward = Callable[[dict[str, object]], None]
Degrade = Callable[[str], None]
Sleep = Callable[[float], Awaitable[None]]
#: "Reachable again": clears the degraded status (``AccountContext.recover``).
Recover = Callable[[], None]


def _no_recover() -> None:
    return None


class _Reconnect(Exception):
    """Slack asked us to move to a fresh connection."""


def websocket_factory(proxy_url: str | None) -> Connect:
    async def connect(url: str) -> SocketLike:
        return cast(SocketLike, await net_proxy.open_websocket(url, proxy_url))

    return connect


async def run(
    adapter: SlackAdapter,
    *,
    forward: Forward,
    degrade: Degrade,
    sleep: Sleep,
    stopping: asyncio.Event,
    connect: Connect,
    recover: Recover = _no_recover,
    backoff: Backoff = DEFAULT_BACKOFF,
) -> None:
    """Run Socket Mode until ``stopping``; ``recover`` fires once per degraded spell, on ``hello``."""
    failures = 0
    degraded = False

    def connected() -> None:
        nonlocal failures, degraded
        failures = 0
        if degraded:
            degraded = False
            recover()

    while not stopping.is_set():
        socket: SocketLike | None = None
        try:
            if adapter.bot_user_id is None:
                await adapter.identify()
            socket = await connect(await adapter.open_connection())
            await _pump(socket, forward=forward, stopping=stopping, on_hello=connected)
        except _Reconnect:
            failures = 0
            continue
        except asyncio.CancelledError:
            raise
        except Exception as error:
            code = slack_api.classify_failure(error)
            slack_api.trace(f"socket mode down: {code} ({type(error).__name__})")
            degrade(code)
            degraded = True
            if code == slack_api.AUTH_FAILED:
                await sleep(backoff.auth_pause_seconds)
                continue
            failures += 1
            await sleep(backoff.delay(failures))
            continue
        finally:
            if socket is not None:
                try:
                    await socket.close()
                except Exception:
                    pass
        # The socket closed without a disconnect envelope: reconnect, but count it.
        failures += 1
        await sleep(backoff.delay(failures))


async def _pump(
    socket: SocketLike,
    *,
    forward: Forward,
    stopping: asyncio.Event,
    on_hello: Callable[[], None],
) -> None:
    """Read envelopes until the socket ends. Raises :class:`_Reconnect` on ``disconnect``."""
    while not stopping.is_set():
        raw = await socket.recv()
        envelope = decode(raw)
        if envelope is None:
            continue
        envelope_id = envelope.get(ENVELOPE_ID)
        if isinstance(envelope_id, str) and envelope_id:
            # Ack first, unconditionally: an unacked envelope is redelivered.
            await socket.send(json.dumps({ENVELOPE_ID: envelope_id}))
        kind = envelope.get("type")
        if kind == TYPE_HELLO:
            on_hello()
        elif kind == TYPE_DISCONNECT:
            raise _Reconnect()
        elif kind == TYPE_EVENTS_API:
            payload = envelope.get("payload")
            if isinstance(payload, dict) and payload.get("type") == EVENT_CALLBACK:
                forward(payload)


def decode(raw: str | bytes) -> dict[str, object] | None:
    try:
        parsed = json.loads(raw.decode() if isinstance(raw, bytes) else raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    return parsed if isinstance(parsed, dict) else None
