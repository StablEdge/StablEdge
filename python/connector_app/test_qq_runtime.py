"""QQ account wiring: adapter plus gateway listener in the shape the provider registry expects."""

import asyncio
import json
from types import SimpleNamespace

from connector_app.providers import qq_runtime
from connector_app.providers.qq import QQAdapter
from connector_app.test_qq_gateway import GATEWAY_OK, HELLO, TOKEN_OK, FakeSocket, dispatch
from connector_app.transport import InMemoryTransport


def test_build_returns_an_adapter_and_a_listener_on_the_given_socket() -> None:
    forwarded: list[dict[str, object]] = []
    stopping = asyncio.Event()
    socket = FakeSocket([HELLO, dispatch("C2C_MESSAGE_CREATE", {"id": "m-1"}, 1)])

    async def connect(_url: str) -> FakeSocket:
        return socket

    async def sleep(_seconds: float) -> None:
        stopping.set()

    adapter, listener = qq_runtime.build(
        app_id="app-1",
        app_secret="secret-1",
        transport=InMemoryTransport([TOKEN_OK, GATEWAY_OK]),
        forward=forwarded.append,
        degrade=lambda _code: None,
        sleep=sleep,
        stopping=stopping,
        connect=connect,
    )
    assert isinstance(adapter, QQAdapter)
    asyncio.run(listener)
    assert forwarded == [{"t": "C2C_MESSAGE_CREATE", "d": {"id": "m-1"}}]
    # The secret is spent on the token exchange only; it never travels over the gateway.
    assert "secret-1" not in json.dumps(socket.sent)


def test_from_context_reads_the_account_context_fields() -> None:
    async def sleep(_seconds: float) -> None:
        return None

    ctx = SimpleNamespace(
        account_id="app-2",
        secret="secret-2",
        transport=InMemoryTransport([]),
        proxy_url=None,
        forward=lambda _event: None,
        degrade=lambda _code: None,
        recover=lambda: None,
        sleep=sleep,
        stopping=asyncio.Event(),
    )
    adapter, listener = qq_runtime.from_context(ctx)
    listener.close()  # never awaited: only the wiring is under test
    assert isinstance(adapter, QQAdapter)


def test_gateway_socket_dials_through_net_proxy(monkeypatch) -> None:  # type: ignore[no-untyped-def]
    # Same route as Discord: every gateway socket goes through ``net_proxy.open_websocket``;
    # no explicit proxy (``None`` / "") means the system proxy.
    seen: list[tuple[str, str | None]] = []

    async def fake_open(url: str, proxy_url: str | None, **_options: object) -> object:
        seen.append((url, proxy_url))
        return object()

    monkeypatch.setattr(qq_runtime.net_proxy, "open_websocket", fake_open)
    for route in (None, "", "http://127.0.0.1:7890"):
        asyncio.run(qq_runtime.websocket_connector(route)("wss://gw"))
    assert seen == [("wss://gw", None), ("wss://gw", None), ("wss://gw", "http://127.0.0.1:7890")]
