"""WeCom account bring-up and its network route: proxy_url vs. system proxy, error classes.

The proxy helpers are the shared ``net_proxy`` (the WeCom stand-in ``wecom_proxy`` was folded
into it at merge time); these cases keep pinning the behaviour WeCom relies on.
"""

import asyncio
import socket

import pytest

from connector_app import net_proxy, wecom_stream
from connector_app.providers import registry, wecom_runtime
from connector_app.providers.wecom import WecomAdapter
from connector_app.transport import InMemoryTransport


def context(proxy_url: str | None, degraded: list[str], statuses: list[str] | None = None) -> registry.AccountContext:
    async def sleep(_: float) -> None:
        return None

    return registry.make_context(
        "wecom",
        "bot-id",
        "s3cret",
        InMemoryTransport(),
        cursor="",
        proxy_url=proxy_url,
        forward=lambda _: None,
        degrade=degraded.append,
        sleep=sleep,
        stopping=asyncio.Event(),
        emit_frame=lambda _kind, _payload: None,
        emit_status=(statuses if statuses is not None else []).append,
    )


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, None),
        ("", None),
        ("  ", None),
        ("http://127.0.0.1:7890", "http://127.0.0.1:7890"),
        ("HTTPS://Proxy.Example:443", "https://proxy.example:443"),
    ],
)
def test_proxy_url_is_normalised_and_blank_means_system(raw: object, expected: str | None) -> None:
    assert net_proxy.parse_proxy_url(raw) == expected


@pytest.mark.parametrize(
    "raw",
    ["ftp://host:21", "http://user:pass@host:1", "http://", 42, "http://" + "a" * 600],
)
def test_unusable_proxy_urls_are_refused(raw: object) -> None:
    with pytest.raises(net_proxy.ProxyConfigError) as caught:
        net_proxy.parse_proxy_url(raw)
    assert str(caught.value) == net_proxy.PROXY_URL_INVALID


def test_socks_without_its_backends_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # Going direct when the user asked for SOCKS is exactly what the proxy was set to avoid.
    monkeypatch.setattr(net_proxy, "_socks_available", lambda: False)
    with pytest.raises(net_proxy.ProxyConfigError):
        net_proxy.parse_proxy_url("socks5://127.0.0.1:1080")
    monkeypatch.setattr(net_proxy, "_socks_available", lambda: True)
    assert net_proxy.parse_proxy_url("socks5://127.0.0.1:1080") == "socks5://127.0.0.1:1080"


def test_explicit_proxy_wins_and_none_follows_the_system() -> None:
    assert net_proxy.httpx_options("http://p:1") == {"proxy": "http://p:1", "trust_env": False}
    assert net_proxy.httpx_options(None) == {"trust_env": True}
    assert net_proxy.websocket_proxy("socks5://p:1") == "socks5://p:1"
    # websockets reads env vars and the Windows registry itself when given True.
    assert net_proxy.websocket_proxy(None) is True


def test_websocket_is_dialled_through_the_account_route(monkeypatch: pytest.MonkeyPatch) -> None:
    import websockets

    seen: list[object] = []

    async def fake_connect(url: str, **kwargs: object) -> object:
        seen.append(kwargs.get("proxy"))
        return object()

    monkeypatch.setattr(websockets, "connect", fake_connect)
    asyncio.run(net_proxy.open_websocket("wss://x", "http://p:1"))
    asyncio.run(net_proxy.open_websocket("wss://x", None))
    assert seen == ["http://p:1", True]


def test_network_errors_are_told_apart_from_local_faults() -> None:
    class ConnectTimeout(Exception):
        pass

    class TransportError(Exception):
        pass

    class HttpxConnectTimeout(ConnectTimeout, TransportError):
        pass

    assert net_proxy.is_network_error(ConnectionRefusedError())
    assert net_proxy.is_network_error(socket.gaierror())
    assert net_proxy.is_network_error(TimeoutError())
    assert net_proxy.is_network_error(HttpxConnectTimeout())
    assert not net_proxy.is_network_error(ValueError("bug"))


def test_the_adapter_downloads_over_the_transport_the_connector_built() -> None:
    # Was ``route_transport``: the connector now builds one transport per account on its proxy
    # route (``main.start`` + ``net_proxy.httpx_options``), so WeCom must use it as is.
    ctx = context("http://p:1", [])
    adapter, listener = wecom_runtime.from_context(ctx)
    listener.close()
    assert isinstance(adapter, WecomAdapter)
    assert adapter._transport is ctx.transport  # noqa: SLF001


def test_build_hands_the_proxy_to_the_long_connection(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}

    async def fake_stream(session: object, **kwargs: object) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(wecom_runtime, "stream_wecom", fake_stream)
    degraded: list[str] = []
    adapter, listener = wecom_runtime.from_context(context("http://127.0.0.1:7890", degraded))
    asyncio.run(listener)
    assert isinstance(adapter, WecomAdapter)
    assert captured["proxy_url"] == "http://127.0.0.1:7890"
    assert captured["bot_id"] == "bot-id"
    assert degraded == []


def test_a_bad_proxy_url_keeps_the_account_down_and_says_why(monkeypatch: pytest.MonkeyPatch) -> None:
    # The check moved to the connector: a bad URL never reaches the WeCom builder.
    from connector_app import main as connector_main
    from connector_app.main import Connector

    statuses: list[tuple[str, str, str, str | None]] = []
    monkeypatch.setattr(
        connector_main,
        "emit_account_status",
        lambda provider, account_id, state, code=None: statuses.append((provider, account_id, state, code)),
    )

    async def scenario() -> bool:
        connector = Connector(InMemoryTransport())
        connector.start(
            {"accounts": [{"provider": "wecom", "account_id": "bot", "secret": "s", "proxy_url": "ftp://x"}]}
        )
        registered = "bot" in connector._accounts  # noqa: SLF001
        await connector.stop()
        return registered

    assert asyncio.run(scenario()) is False
    # T-0452: the account is known, so the status names it.
    assert ("wecom", "bot", "degraded", net_proxy.PROXY_URL_INVALID) in statuses


def test_recovery_reports_healthy_through_the_injected_emitter(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}

    async def fake_stream(session: object, **kwargs: object) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(wecom_runtime, "stream_wecom", fake_stream)
    statuses: list[str] = []
    _, listener = wecom_runtime.from_context(context(None, [], statuses))
    asyncio.run(listener)
    recover = captured["recover"]
    assert callable(recover)
    recover()
    assert statuses == [registry.STATE_HEALTHY]


def test_the_start_frame_proxy_url_reaches_the_wecom_account(monkeypatch: pytest.MonkeyPatch) -> None:
    from connector_app.main import Connector

    captured: dict[str, object] = {}

    async def fake_stream(session: object, **kwargs: object) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(wecom_runtime, "stream_wecom", fake_stream)

    async def scenario() -> object:
        connector = Connector(InMemoryTransport())
        connector.start(
            {"accounts": [{"provider": "wecom", "account_id": "bot", "secret": "s", "proxy_url": "http://p:8080"}]}
        )
        await asyncio.sleep(0)
        adapter = connector._accounts["bot"].adapter
        await connector.stop()
        return adapter

    assert isinstance(asyncio.run(scenario()), WecomAdapter)
    assert captured["proxy_url"] == "http://p:8080"


def test_a_local_fault_while_dialling_is_not_reported_as_network() -> None:
    degraded: list[str] = []
    stopping = asyncio.Event()

    async def broken_connect(url: str) -> object:
        raise ValueError("bug, not the network")

    async def sleep(_: float) -> None:
        stopping.set()

    from connector_app.providers.wecom_session import WecomSession

    asyncio.run(
        wecom_stream.stream_wecom(
            WecomSession(),
            bot_id="b",
            secret="s",
            forward=lambda _: None,
            degrade=degraded.append,
            recover=lambda: None,
            sleep=sleep,
            stopping=stopping,
            connect=broken_connect,  # type: ignore[arg-type]
        )
    )
    assert degraded == ["CHANNEL_PROVIDER_TRANSPORT_FAILED"]
