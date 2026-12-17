"""How each provider *produces* inbound events.

Every path here dials out — long polling for Telegram, a gateway websocket for DingTalk, an
SDK long connection for Lark (see ``providers/lark.py``). None of them needs a public
callback URL, which is the whole reason a desktop install can act as a bot at all.

The loops take callbacks instead of the ``Connector`` itself so that they can be driven in
tests with a fake socket, and so the process's only stdout writer stays in ``main.py``.
"""

import asyncio
import sys
from collections.abc import Awaitable, Callable
from typing import Protocol, cast

from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.dingtalk import (
    BOT_MESSAGE_TOPIC,
    DingTalkAdapter,
    decode_stream_frame,
    stream_ack,
)
from connector_app.providers.telegram import TelegramAdapter
from connector_app.providers.wechat import WechatAdapter
from connector_app.providers.wechat_api import StaleTokenError

#: Wait before retrying a failed poll/connect so a broken credential cannot flood a provider.
BACKOFF_SECONDS = 5.0
#: WeChat pauses a whole account for this long after the server says the token is stale.
#: Hammering a revoked token is what gets a client blocked; only a fresh QR scan fixes it.
STALE_TOKEN_PAUSE_SECONDS = 60 * 60.0
ERROR_UNAVAILABLE = "CHANNEL_PROVIDER_UNAVAILABLE"
ERROR_TRANSPORT_FAILED = "CHANNEL_PROVIDER_TRANSPORT_FAILED"
ERROR_WECHAT_TOKEN_STALE = "CHANNEL_PROVIDER_WECHAT_TOKEN_STALE"

Forward = Callable[[dict[str, object]], None]
Degrade = Callable[[str], None]
#: "This account is reachable again"; the loops call it once per degraded spell.
Recover = Callable[[], None]
Sleep = Callable[[float], Awaitable[None]]
#: Reports the provider's own resume cursor to the Host, which is the only side that persists it.
ReportCursor = Callable[[str], None]


class StreamSocket(Protocol):
    async def send(self, message: str) -> None: ...

    async def recv(self) -> str | bytes: ...

    async def close(self) -> None: ...


SocketFactory = Callable[[str], Awaitable[StreamSocket]]


def _no_recover() -> None:
    return None


class _Spell:
    """Tracks one degraded spell so recovery is reported once, and only after a failure.

    Reporting healthy without having degraded would be harmless for the ledger, but would
    write a status frame on every successful poll round.
    """

    def __init__(self, degrade: Degrade, recover: Recover) -> None:
        self._degrade = degrade
        self._recover = recover
        self._down = False

    def fail(self, code: str) -> None:
        self._down = True
        self._degrade(code)

    def ok(self) -> None:
        if self._down:
            self._down = False
            self._recover()


async def poll_telegram(
    adapter: TelegramAdapter,
    *,
    forward: Forward,
    degrade: Degrade,
    sleep: Sleep,
    stopping: asyncio.Event,
    recover: Recover = _no_recover,
) -> None:
    """Long-poll Telegram, advancing its acknowledgement cursor as updates are consumed."""
    spell = _Spell(degrade, recover)
    offset = 0
    while not stopping.is_set():
        try:
            updates, offset = await adapter.fetch_updates(offset)
        except ProviderPayloadError:
            # Provider-side refusal (bad token, revoked bot). Report once per attempt and
            # back off; the Host decides whether to surface or restart.
            spell.fail(ERROR_UNAVAILABLE)
            await sleep(BACKOFF_SECONDS)
            continue
        except Exception:
            spell.fail(ERROR_TRANSPORT_FAILED)
            await sleep(BACKOFF_SECONDS)
            continue
        spell.ok()
        for item in updates:
            forward(item)


async def poll_wechat(
    adapter: WechatAdapter,
    *,
    forward: Forward,
    degrade: Degrade,
    sleep: Sleep,
    stopping: asyncio.Event,
    report_cursor: ReportCursor,
    recover: Recover = _no_recover,
) -> None:
    """Long-poll iLink and hand the Host every cursor the server hands us.

    The cursor is reported after **every** round, including empty ones: the server advances
    it to acknowledge "you have seen everything up to here", and skipping those rounds means
    a restart replays a batch of already-answered messages.

    A stale token is terminal until the user re-scans, so it parks the loop for an hour
    rather than retrying — the official client does the same, and continuing to poll with a
    revoked credential is what gets a client blocked outright.
    """
    spell = _Spell(degrade, recover)
    await adapter.notify(online=True)
    try:
        while not stopping.is_set():
            try:
                updates = await adapter.fetch_updates()
            except StaleTokenError:
                print(
                    "[wechat] bot token is no longer valid; re-scan the QR code to reconnect",
                    file=sys.stderr,
                    flush=True,
                )
                spell.fail(ERROR_WECHAT_TOKEN_STALE)
                await sleep(STALE_TOKEN_PAUSE_SECONDS)
                continue
            except ProviderPayloadError:
                spell.fail(ERROR_UNAVAILABLE)
                await sleep(BACKOFF_SECONDS)
                continue
            except Exception:
                # Client-side timeouts land here too, and they are the normal outcome of a
                # long poll that nobody spoke during. Backing off is cheap; distinguishing
                # them would cost a transport-specific exception type for no gain.
                spell.fail(ERROR_TRANSPORT_FAILED)
                await sleep(BACKOFF_SECONDS)
                continue
            spell.ok()
            report_cursor(adapter.cursor)
            for item in updates:
                forward(item)
    finally:
        # Best effort: the Host may already be killing us, but when it is a clean stop the
        # other side should not be left looking at a bot that appears online.
        await adapter.notify(online=False)


async def stream_dingtalk(
    adapter: DingTalkAdapter,
    *,
    forward: Forward,
    degrade: Degrade,
    sleep: Sleep,
    stopping: asyncio.Event,
    connect: SocketFactory | None = None,
    recover: Recover = _no_recover,
) -> None:
    """Hold the DingTalk gateway socket open, acking every frame it sends.

    The endpoint and ticket are single-use, so a dropped connection means going back through
    ``/gateway/connections/open`` rather than redialling the same URL.
    """
    open_socket = connect or _connect_websocket
    spell = _Spell(degrade, recover)
    while not stopping.is_set():
        socket: StreamSocket | None = None
        try:
            endpoint, ticket = await adapter.open_connection()
            socket = await open_socket(f"{endpoint}?ticket={ticket}")
            print("[DingTalk] Stream connection established", file=sys.stderr, flush=True)
            spell.ok()
            while not stopping.is_set():
                raw = await socket.recv()
                decoded = decode_stream_frame(raw.decode() if isinstance(raw, bytes) else raw)
                if decoded is None:
                    print(
                        "[DingTalk] received an unrecognized Stream frame",
                        file=sys.stderr,
                        flush=True,
                    )
                    continue
                topic, message_id, data = decoded
                print(
                    f"[DingTalk] received Stream frame topic={topic}",
                    file=sys.stderr,
                    flush=True,
                )
                # Everything gets acked, keepalives included: an unacknowledged frame is
                # redelivered and eventually costs us the connection. SYSTEM/ping validation
                # additionally requires echoing its data exactly like the official SDK.
                await socket.send(stream_ack(message_id, data))
                print(
                    f"[DingTalk] acknowledged Stream frame topic={topic}",
                    file=sys.stderr,
                    flush=True,
                )
                if topic == BOT_MESSAGE_TOPIC:
                    forward(data)
        except ProviderPayloadError as error:
            print(f"[DingTalk] Stream registration rejected: {error}", file=sys.stderr, flush=True)
            spell.fail(ERROR_UNAVAILABLE)
            await sleep(BACKOFF_SECONDS)
        except Exception as error:
            # Do not print endpoint/ticket or credentials. The exception class is enough to
            # distinguish DNS/TLS/WebSocket failures from a provider-side rejection.
            print(
                f"[DingTalk] Stream transport failed: {type(error).__name__}",
                file=sys.stderr,
                flush=True,
            )
            spell.fail(ERROR_TRANSPORT_FAILED)
            await sleep(BACKOFF_SECONDS)
        finally:
            if socket is not None:
                try:
                    await socket.close()
                except Exception:
                    # Already-dead sockets are the normal case here; reconnecting is what
                    # matters, and a close error must not skip the retry.
                    pass


async def connect_websocket(url: str) -> StreamSocket:
    """The default socket factory, shared with listeners that live in their own module."""
    return await _connect_websocket(url)


async def _connect_websocket(url: str) -> StreamSocket:
    # Imported lazily so the module stays importable in a minimal environment, the same way
    # the HTTP transport defers httpx.
    import websockets

    return cast(StreamSocket, await websockets.connect(url))
