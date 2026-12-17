"""QQ gateway listener: handshake, resume, dispatch forwarding, error classes and backoff."""

import asyncio
import json

from connector_app import qq_gateway
from connector_app.providers.qq_api import QQApi, QQToken
from connector_app.transport import InMemoryTransport, TransportResponse

TOKEN_OK = TransportResponse(200, {"access_token": "tok-1", "expires_in": "7200"})
GATEWAY_OK = TransportResponse(200, {"url": "wss://gw.invalid"})
HELLO = json.dumps({"op": 10, "d": {"heartbeat_interval": 41250}})


class FakeSocket:
    def __init__(self, frames: list[str]) -> None:
        self._frames = list(frames)
        self.sent: list[dict[str, object]] = []
        self.closed = False

    async def send(self, message: str) -> None:
        self.sent.append(json.loads(message))

    async def recv(self) -> str:
        if self._frames:
            return self._frames.pop(0)
        raise ConnectionError("socket closed")

    async def close(self) -> None:
        self.closed = True


def dispatch(event: str, data: dict[str, object], seq: int) -> str:
    return json.dumps({"op": 0, "t": event, "d": data, "s": seq})


def run(api: QQApi, sockets: list[FakeSocket], rounds: int = 1) -> tuple[list[dict], list[str], list[float]]:
    forwarded: list[dict[str, object]] = []
    degraded: list[str] = []
    pauses: list[float] = []
    stopping = asyncio.Event()

    async def sleep(seconds: float) -> None:
        pauses.append(seconds)
        if len(pauses) >= rounds:
            stopping.set()

    async def connect(_url: str) -> FakeSocket:
        return sockets.pop(0)

    asyncio.run(
        qq_gateway.stream_qq(
            api, forward=forwarded.append, degrade=degraded.append, sleep=sleep, stopping=stopping, connect=connect
        )
    )
    return forwarded, degraded, pauses


def api(*responses: TransportResponse) -> QQApi:
    transport = InMemoryTransport([TOKEN_OK, *responses])
    return QQApi(transport, QQToken(transport, "app-1", "secret-1"))


def test_identify_then_forward_only_message_events() -> None:
    socket = FakeSocket(
        [
            HELLO,
            dispatch("READY", {"session_id": "S"}, 1),
            dispatch("GUILD_CREATE", {"id": "g"}, 2),
            dispatch("C2C_MESSAGE_CREATE", {"id": "m-1"}, 3),
        ]
    )
    forwarded, degraded, _ = run(api(GATEWAY_OK), [socket])
    identify = socket.sent[0]
    assert identify["op"] == 2
    assert identify["d"]["token"] == "QQBot tok-1"
    assert identify["d"]["intents"] == qq_gateway.DEFAULT_INTENTS
    assert forwarded == [{"t": "C2C_MESSAGE_CREATE", "d": {"id": "m-1"}}]
    assert degraded == ["CHANNEL_PROVIDER_TRANSPORT_FAILED"]
    assert socket.closed


def test_reconnect_resumes_the_session_with_the_last_sequence() -> None:
    first = FakeSocket(
        [HELLO, dispatch("READY", {"session_id": "S"}, 1), dispatch("C2C_MESSAGE_CREATE", {"id": "m"}, 7)]
    )
    second = FakeSocket([HELLO])
    run(api(GATEWAY_OK, GATEWAY_OK), [first, second], rounds=2)
    resume = second.sent[0]
    assert resume["op"] == 6
    assert resume["d"] == {"token": "QQBot tok-1", "session_id": "S", "seq": 7}


def test_invalid_session_falls_back_to_identify() -> None:
    first = FakeSocket([HELLO, dispatch("READY", {"session_id": "S"}, 1), json.dumps({"op": 9, "d": False})])
    second = FakeSocket([HELLO])
    run(api(GATEWAY_OK, GATEWAY_OK), [first, second], rounds=2)
    assert second.sent[0]["op"] == 2


def test_refused_credential_is_reported_as_auth_not_network() -> None:
    transport = InMemoryTransport([TransportResponse(200, {"code": 100016})])
    _, degraded, pauses = run(QQApi(transport, QQToken(transport, "a", "s")), [])
    assert degraded == ["CHANNEL_PROVIDER_QQ_AUTH"]
    assert pauses == [qq_gateway.AUTH_RETRY_PAUSE_S]


def test_backoff_grows_exponentially_and_is_capped() -> None:
    assert [qq_gateway.backoff_seconds(n) for n in (1, 2, 3)] == [1.0, 2.0, 4.0]
    assert qq_gateway.backoff_seconds(50) == qq_gateway.BACKOFF_MAX_S


def test_consecutive_network_failures_back_off_longer() -> None:
    sockets = [FakeSocket([]), FakeSocket([])]
    _, degraded, pauses = run(api(GATEWAY_OK, GATEWAY_OK), sockets, rounds=2)
    assert degraded == ["CHANNEL_PROVIDER_TRANSPORT_FAILED"] * 2
    assert pauses == [1.0, 2.0]
