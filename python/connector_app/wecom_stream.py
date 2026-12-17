"""The WeCom AI bot long connection: subscribe, heartbeat, dispatch, reconnect.

One socket per bot (WeCom kicks the older one when a second subscribes). Each round:

1. dial ``wss://openws.work.weixin.qq.com`` and send ``aibot_subscribe`` with BotID + Secret;
2. a non-zero ``errcode`` on that receipt is a **credential** problem, reported as
   ``CHANNEL_PROVIDER_AUTH_FAILED``; failing to reach the endpoint at all (DNS, TLS, refused,
   timed out) is a **network** problem, reported as ``CHANNEL_PROVIDER_NETWORK_UNREACHABLE``.
   The two need different fixes — re-copy the Secret vs. check the proxy/firewall — so they
   are never folded into one code. Anything else that breaks the dial is a local fault
   (``CHANNEL_PROVIDER_TRANSPORT_FAILED``), so a bug never masquerades as a bad network;
3. ping every 30 s; two unanswered pings in a row mean the socket is dead;
4. callbacks go to ``forward``, receipts to the session, ``disconnected_event`` ends the loop
   for good (``CHANNEL_PROVIDER_WECOM_SUPERSEDED``): reconnecting would only kick the other
   client off, and the two would take turns forever.

The socket goes through the account's ``proxy_url`` when set, else the system proxy (see
``connector_app/net_proxy``).

Reconnects back off exponentially (1 s doubling to 30 s), reset after a successful subscribe.
Repeated credential refusals park the loop for an hour rather than hammer a wrong Secret.
Neither the Secret nor any frame body is ever printed.
"""

import asyncio
import json
import sys
from collections.abc import Callable
from typing import cast

from connector_app import net_proxy
from connector_app.inbound import Degrade, Forward, Sleep, SocketFactory, StreamSocket
from connector_app.providers.wecom_constants import (
    AUTH_PARK_S,
    CMD_EVENT_CALLBACK,
    CMD_MSG_CALLBACK,
    CMD_PING,
    CMD_SUBSCRIBE,
    ERR_AUTH_FAILED,
    ERR_NETWORK_UNREACHABLE,
    ERR_SUPERSEDED,
    ERR_TRANSPORT_FAILED,
    EVENT_DISCONNECTED,
    HEARTBEAT_INTERVAL_S,
    MAX_AUTH_FAILURES,
    MAX_MISSED_PONGS,
    RECONNECT_BASE_S,
    RECONNECT_MAX_S,
    WS_URL,
)
from connector_app.providers.wecom_session import WecomNotConnected, WecomRequestError, WecomSession

Recover = Callable[[], None]
_LOG_PREFIX = "[WeCom]"


class WecomSuperseded(Exception):
    """Another client subscribed with this bot; WeCom closed us on purpose."""


class _SocketDead(ConnectionError):
    """Heartbeats went unanswered; the socket is open on paper only."""


def backoff_delay(attempt: int, *, base: float = RECONNECT_BASE_S, ceiling: float = RECONNECT_MAX_S) -> float:
    """Delay before reconnect number ``attempt`` (1-based): base · 2^(attempt-1), capped."""
    return min(base * (2 ** max(attempt - 1, 0)), ceiling)


async def stream_wecom(
    session: WecomSession,
    *,
    bot_id: str,
    secret: str,
    forward: Forward,
    degrade: Degrade,
    recover: Recover,
    sleep: Sleep,
    stopping: asyncio.Event,
    connect: SocketFactory | None = None,
    proxy_url: str | None = None,
    heartbeat_s: float = HEARTBEAT_INTERVAL_S,
) -> None:
    open_socket = connect or _socket_factory(proxy_url)
    network_failures = 0
    auth_failures = 0
    degraded = False
    while not stopping.is_set():
        socket: StreamSocket | None = None
        reader: asyncio.Task[None] | None = None
        subscribed = False
        try:
            socket = await open_socket(WS_URL)
            session.attach(socket)
            reader = asyncio.create_task(_read(socket, session, forward))
            await _subscribe(session, reader, bot_id, secret)
            subscribed = True
            network_failures = auth_failures = 0
            if degraded:
                degraded = False
                recover()
            _log("long connection subscribed")
            await _hold(session, reader, heartbeat_s)
        except WecomSuperseded:
            _log("another client took over this bot; not reconnecting")
            degrade(ERR_SUPERSEDED)
            return
        except WecomRequestError as error:
            auth_failures += 1
            _log(f"subscribe rejected errcode={error.errcode}")
            degrade(ERR_AUTH_FAILED)
            degraded = True
            if auth_failures >= MAX_AUTH_FAILURES:
                auth_failures = 0
                await sleep(AUTH_PARK_S)
            else:
                await sleep(backoff_delay(auth_failures))
        except asyncio.CancelledError:
            raise
        except Exception as error:
            # Class name only: websocket errors can echo the URL and request headers.
            _log(f"connection failed: {type(error).__name__}")
            if not subscribed:
                network_failures += 1
                degrade(ERR_NETWORK_UNREACHABLE if net_proxy.is_network_error(error) else ERR_TRANSPORT_FAILED)
                degraded = True
            else:
                # A drop after a good subscribe is routine (idle NAT, server restart): redial
                # after the base delay without flagging the account; only a failed redial reports.
                network_failures = 1
            await sleep(backoff_delay(network_failures))
        finally:
            session.detach()
            if reader is not None and not reader.done():
                reader.cancel()
            if socket is not None:
                try:
                    await socket.close()
                except Exception:
                    # A dead socket failing to close is the normal case; the retry matters more.
                    pass


def _socket_factory(proxy_url: str | None) -> SocketFactory:
    async def open_socket(url: str) -> StreamSocket:
        return cast(StreamSocket, await net_proxy.open_websocket(url, proxy_url))

    return open_socket


async def _subscribe(session: WecomSession, reader: asyncio.Task[None], bot_id: str, secret: str) -> None:
    request = asyncio.create_task(session.request(CMD_SUBSCRIBE, {"bot_id": bot_id, "secret": secret}))
    done, _ = await asyncio.wait({request, reader}, return_when=asyncio.FIRST_COMPLETED)
    if request not in done:
        request.cancel()
        # The socket closed before the receipt: surface the reader's error (or a plain drop).
        reader.result()
        raise WecomNotConnected()
    request.result()


async def _hold(session: WecomSession, reader: asyncio.Task[None], heartbeat_s: float) -> None:
    heartbeat = asyncio.create_task(_heartbeat(session, heartbeat_s))
    try:
        done, _ = await asyncio.wait({reader, heartbeat}, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            task.result()
        raise WecomNotConnected()
    finally:
        heartbeat.cancel()


async def _heartbeat(session: WecomSession, interval: float) -> None:
    missed = 0
    while True:
        await asyncio.sleep(interval)
        try:
            await session.request(CMD_PING, None)
            missed = 0
        except (TimeoutError, WecomRequestError):
            missed += 1
            if missed >= MAX_MISSED_PONGS:
                raise _SocketDead() from None


async def _read(socket: StreamSocket, session: WecomSession, forward: Forward) -> None:
    while True:
        raw = await socket.recv()
        frame = decode_frame(raw.decode() if isinstance(raw, bytes) else raw)
        if frame is None:
            continue
        cmd = frame.get("cmd")
        if cmd == CMD_MSG_CALLBACK:
            forward(frame)
        elif cmd == CMD_EVENT_CALLBACK:
            if event_type(frame) == EVENT_DISCONNECTED:
                raise WecomSuperseded()
            # Other events (enter_chat, template card clicks) carry no message to answer.
        else:
            session.resolve(frame)


def decode_frame(raw: str) -> dict[str, object] | None:
    """One frame, or ``None`` for anything unparseable — a bad frame must not drop the socket."""
    try:
        frame = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None
    return frame if isinstance(frame, dict) else None


def event_type(frame: dict[str, object]) -> str:
    body = frame.get("body")
    event = body.get("event") if isinstance(body, dict) else None
    kind = event.get("eventtype") if isinstance(event, dict) else None
    return kind if isinstance(kind, str) else ""


def _log(message: str) -> None:
    print(f"{_LOG_PREFIX} {message}", file=sys.stderr, flush=True)
