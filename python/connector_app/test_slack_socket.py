"""Socket Mode loop: acks, reconnects, backoff and the network-vs-token split (fake socket)."""

import asyncio
import json

from connector_app import main as connector_main
from connector_app import net_proxy
from connector_app.main import Connector
from connector_app.providers import registry, slack_api, slack_socket
from connector_app.providers.base import ProviderPayloadError
from connector_app.providers.slack import SlackAdapter
from connector_app.transport import InMemoryTransport, TransportResponse

CREDENTIAL = json.dumps({"app_token": "xapp-1", "bot_token": "xoxb-1"})


class FakeSocket:
    def __init__(self, frames: list[object], stopping: asyncio.Event) -> None:
        self._frames = [json.dumps(frame) if isinstance(frame, dict) else frame for frame in frames]
        self._stopping = stopping
        self.sent: list[dict[str, object]] = []
        self.closed = False

    async def send(self, message: str) -> None:
        self.sent.append(json.loads(message))

    async def recv(self) -> str:
        if not self._frames:
            self._stopping.set()
            raise ConnectionResetError()
        return str(self._frames.pop(0))

    async def close(self) -> None:
        self.closed = True


def identified_adapter(transport: InMemoryTransport) -> SlackAdapter:
    return SlackAdapter(transport, app_token="xapp-1", bot_token="xoxb-1")


def opens(count: int) -> list[TransportResponse]:
    auth = TransportResponse(200, {"ok": True, "user_id": "U0BOT", "bot_id": "B0BOT"})
    return [auth] + [TransportResponse(200, {"ok": True, "url": "wss://slack/x"})] * count


def drive(frames_per_connection: list[list[object]], responses: list[TransportResponse]) -> dict[str, list]:
    stopping = asyncio.Event()
    forwarded: list[dict[str, object]] = []
    degraded: list[str] = []
    waits: list[float] = []
    sockets: list[FakeSocket] = []

    async def connect(url: str) -> FakeSocket:
        frames = frames_per_connection.pop(0) if frames_per_connection else []
        socket = FakeSocket(frames, stopping)
        sockets.append(socket)
        return socket

    async def sleep(seconds: float) -> None:
        waits.append(seconds)

    asyncio.run(
        slack_socket.run(
            identified_adapter(InMemoryTransport(responses)),
            forward=forwarded.append,
            degrade=degraded.append,
            sleep=sleep,
            stopping=stopping,
            connect=connect,  # type: ignore[arg-type]
        )
    )
    return {"forwarded": forwarded, "degraded": degraded, "waits": waits, "sockets": sockets}


def test_every_envelope_is_acked_and_events_are_forwarded() -> None:
    event = {"type": "event_callback", "event": {"type": "message", "channel": "D1", "ts": "1.0"}}
    result = drive(
        [[{"type": "hello"}, {"type": "events_api", "envelope_id": "e-1", "payload": event}, "not json"]],
        opens(1),
    )
    assert result["forwarded"] == [event]
    assert result["sockets"][0].sent == [{"envelope_id": "e-1"}]
    assert result["sockets"][0].closed


def test_disconnect_reconnects_immediately_without_backoff() -> None:
    result = drive([[{"type": "hello"}, {"type": "disconnect", "reason": "refresh"}], [{"type": "hello"}]], opens(2))
    assert len(result["sockets"]) == 2
    # 第二条连接以网络错误结束（FakeSocket 读空即断），这时才第一次退避。
    assert result["waits"] == [slack_socket.DEFAULT_BACKOFF.initial_seconds]


def test_backoff_grows_exponentially_and_is_capped() -> None:
    backoff = slack_socket.Backoff(initial_seconds=1, factor=2, max_seconds=10)
    assert [backoff.delay(n) for n in range(1, 6)] == [1, 2, 4, 8, 10]


def test_a_refused_token_is_reported_as_auth_and_paused_long() -> None:
    stopping = asyncio.Event()
    degraded: list[str] = []
    waits: list[float] = []

    async def sleep(seconds: float) -> None:
        waits.append(seconds)
        stopping.set()

    refused = TransportResponse(200, {"ok": False, "error": "invalid_auth"})
    asyncio.run(
        slack_socket.run(
            identified_adapter(InMemoryTransport([refused])),
            forward=lambda _payload: None,
            degrade=degraded.append,
            sleep=sleep,
            stopping=stopping,
            connect=None,  # type: ignore[arg-type]
        )
    )
    assert degraded == [slack_api.AUTH_FAILED]
    assert waits == [slack_socket.DEFAULT_BACKOFF.auth_pause_seconds]


def test_an_unreachable_network_says_so_instead_of_blaming_the_token() -> None:
    stopping = asyncio.Event()
    degraded: list[str] = []

    async def unreachable(url: str) -> FakeSocket:
        raise ConnectionRefusedError()

    async def sleep(seconds: float) -> None:
        stopping.set()

    asyncio.run(
        slack_socket.run(
            identified_adapter(InMemoryTransport(opens(1))),
            forward=lambda _payload: None,
            degrade=degraded.append,
            sleep=sleep,
            stopping=stopping,
            connect=unreachable,  # type: ignore[arg-type]
        )
    )
    assert degraded == [slack_api.NETWORK_UNREACHABLE]


async def noop_sleep(_seconds: float) -> None:
    return None


def context(secret: str, degraded: list[str]) -> registry.AccountContext:
    return registry.AccountContext(
        account_id="A1",
        secret=secret,
        transport=InMemoryTransport(),
        cursor="",
        proxy_url=None,
        forward=lambda _payload: None,
        degrade=degraded.append,
        sleep=noop_sleep,
        stopping=asyncio.Event(),
        report_cursor=lambda _cursor: None,
        recover=lambda: None,
    )


def test_build_rejects_an_unreadable_credential_up_front() -> None:
    degraded: list[str] = []
    assert registry.register("slack", context("xoxb-only", degraded)) is None
    assert degraded == [slack_api.CREDENTIAL_INVALID]
    registration = registry.register("slack", context(CREDENTIAL, degraded))
    assert registration is not None and registration.listener is not None
    registration.listener.close()


def start_one(monkeypatch, account: dict[str, object]) -> tuple[Connector, list[tuple[str, ...]], list[object]]:
    """Start a connector with one account; listeners are captured and closed, not run.

    Unscoped statuses land as ``(state, code)``, per-account ones as
    ``(provider, account_id, state, code)``.
    """
    statuses: list[tuple[str, ...]] = []
    listeners: list[object] = []
    monkeypatch.setattr(connector_main, "emit_status", lambda state, code=None: statuses.append((state, code)))
    monkeypatch.setattr(
        connector_main,
        "emit_account_status",
        lambda provider, account_id, state, code=None: statuses.append((provider, account_id, state, code)),
    )

    def spawn(_self: Connector, coroutine) -> None:
        listeners.append(coroutine)
        coroutine.close()

    monkeypatch.setattr(Connector, "_spawn_listener", spawn)
    connector = Connector(InMemoryTransport())
    connector.start({"accounts": [account]})
    return connector, statuses, listeners


def test_start_refuses_a_credentialed_proxy_instead_of_going_direct(monkeypatch) -> None:
    # 原 dial_out.launch 的代理校验已并入 main.Connector.start（与企微同一条路径）。
    account = {"provider": "slack", "account_id": "A1", "secret": CREDENTIAL, "proxy_url": "http://user:pw@proxy:1"}
    connector, statuses, listeners = start_one(monkeypatch, account)
    # T-0452: the account is known, so the status names it.
    assert ("slack", "A1", "degraded", net_proxy.PROXY_URL_INVALID) in statuses
    assert listeners == []
    assert "A1" not in connector._accounts  # noqa: SLF001


def test_start_files_the_adapter_and_spawns_the_listener(monkeypatch) -> None:
    account = {"provider": "slack", "account_id": "A1", "secret": CREDENTIAL, "proxy_url": ""}
    connector, statuses, listeners = start_one(monkeypatch, account)
    assert isinstance(connector._accounts["A1"].adapter, SlackAdapter)  # noqa: SLF001
    assert len(listeners) == 1
    assert statuses == []


class TransportError(Exception):
    """Stand-ins with httpx's class names; classification is by name so httpx stays lazy."""


class ConnectError(TransportError):
    pass


def test_failures_are_split_into_network_credential_and_other() -> None:
    # 迁自 Slack 的 test_proxy.py：分类函数现在是 slack_api.classify_failure（底层 net_proxy.is_network_error）。
    assert slack_api.classify_failure(ConnectionRefusedError()) == slack_api.NETWORK_UNREACHABLE
    assert slack_api.classify_failure(TimeoutError()) == slack_api.NETWORK_UNREACHABLE
    assert slack_api.classify_failure(ConnectError()) == slack_api.NETWORK_UNREACHABLE
    auth = ProviderPayloadError(slack_api.AUTH_FAILED)
    assert slack_api.classify_failure(auth) == slack_api.AUTH_FAILED
    assert slack_api.classify_failure(ValueError()) == slack_api.TRANSPORT_FAILED


def test_hello_after_a_failure_reports_recovery_once() -> None:
    stopping = asyncio.Event()
    degraded: list[str] = []
    recovered: list[bool] = []
    attempts = [0]

    async def connect(url: str) -> FakeSocket:
        attempts[0] += 1
        if attempts[0] == 1:
            raise ConnectionRefusedError()
        return FakeSocket([{"type": "hello"}, {"type": "hello"}], stopping)

    async def sleep(_seconds: float) -> None:
        return None

    asyncio.run(
        slack_socket.run(
            identified_adapter(InMemoryTransport(opens(2))),
            forward=lambda _payload: None,
            degrade=degraded.append,
            recover=lambda: recovered.append(True),
            sleep=sleep,
            stopping=stopping,
            connect=connect,  # type: ignore[arg-type]
        )
    )
    assert degraded[0] == slack_api.NETWORK_UNREACHABLE
    # 断线后第一次 hello 才清 degraded；同一条连接上的第二次 hello 不重复报。
    assert recovered == [True]
