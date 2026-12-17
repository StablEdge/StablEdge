"""Discord Gateway: identify, heartbeat ACKs, resume, close codes, auth vs network errors."""

import asyncio
import json

from connector_app import net_proxy
from connector_app.providers import discord_gateway
from connector_app.providers import discord_protocol as gw
from connector_app.providers.discord_rest import DiscordRest
from connector_app.transport import InMemoryTransport, TransportResponse

TOKEN = "bot-token-secret"
GATEWAY_URL = "wss://gateway.discord.invalid"
RESUME_URL = "wss://resume.discord.invalid"


class ClosedByPeer(Exception):
    """Stands in for ``websockets.ConnectionClosedError``: carries ``rcvd.code``."""

    def __init__(self, code: int) -> None:
        super().__init__(code)
        self.rcvd = type("Close", (), {"code": code})()


class FakeSocket:
    def __init__(self, frames: list[object], *, then: BaseException | None = None) -> None:
        self.frames = list(frames)
        self.sent: list[dict[str, object]] = []
        self.then = then or ClosedByPeer(1006)
        self.closed_with: int | None = None
        self._wake = asyncio.Event()

    async def send(self, message: str) -> None:
        self.sent.append(json.loads(message))

    async def recv(self) -> str:
        if self.frames:
            frame = self.frames.pop(0)
            if isinstance(frame, BaseException):
                raise frame
            return json.dumps(frame)
        raise self.then

    async def close(self, code: int = 1000) -> None:
        self.closed_with = code


def hello(interval: int = 41250) -> dict[str, object]:
    return {"op": gw.OP_HELLO, "d": {"heartbeat_interval": interval}}


def ready(seq: int = 1) -> dict[str, object]:
    return {
        "op": gw.OP_DISPATCH,
        "t": gw.EVENT_READY,
        "s": seq,
        "d": {"session_id": "sess", "resume_gateway_url": RESUME_URL, "user": {"id": "999"}},
    }


class Harness:
    def __init__(self, sockets: list[FakeSocket], responses: list[TransportResponse] | None = None) -> None:
        self.sockets = sockets
        self.urls: list[str] = []
        self.forwarded: list[dict[str, object]] = []
        self.degraded: list[str] = []
        self.slept: list[float] = []
        self.ready_ids: list[str] = []
        self.stopping = asyncio.Event()
        self.transport = InMemoryTransport(responses or [TransportResponse(200, {"url": GATEWAY_URL})])
        self.state = discord_gateway.GatewayState()

    async def connect(self, url: str) -> FakeSocket:
        self.urls.append(url)
        if not self.sockets:
            self.stopping.set()
            raise ConnectionRefusedError()
        return self.sockets.pop(0)

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        if not self.sockets:
            self.stopping.set()

    def run(self) -> None:
        hooks = discord_gateway.GatewayHooks(
            forward=self.forwarded.append,
            degrade=self.degraded.append,
            on_ready=self.ready_ids.append,
            sleep=self.sleep,
            stopping=self.stopping,
            rand=lambda: 0.5,
        )
        rest = DiscordRest(self.transport, TOKEN, sleep=self.sleep)
        asyncio.run(discord_gateway.run_gateway(TOKEN, rest, self.connect, hooks, self.state))


def test_identify_carries_token_and_intents_then_messages_flow() -> None:
    message = {"op": gw.OP_DISPATCH, "t": gw.EVENT_MESSAGE_CREATE, "s": 2, "d": {"id": "m"}}
    socket = FakeSocket([hello(), ready(), message])
    harness = Harness([socket])
    harness.run()
    identify = socket.sent[0]
    assert identify["op"] == gw.OP_IDENTIFY
    assert identify["d"]["token"] == TOKEN
    assert identify["d"]["intents"] & gw.INTENT_MESSAGE_CONTENT
    assert harness.forwarded == [{"id": "m"}]
    assert harness.ready_ids == ["999"]
    assert harness.state.seq == 2
    assert harness.urls[0].startswith(GATEWAY_URL)


def test_a_dropped_connection_resumes_on_the_resume_url_with_the_last_seq() -> None:
    first = FakeSocket([hello(), ready(seq=5)])
    second = FakeSocket([hello()])
    harness = Harness([first, second])
    harness.run()
    resume = second.sent[0]
    assert resume == {"op": gw.OP_RESUME, "d": {"token": TOKEN, "session_id": "sess", "seq": 5}}
    assert harness.urls[1].startswith(RESUME_URL)
    # We close with a non-1000 code: 1000 would end the session and forbid the resume.
    assert first.closed_with == gw.RESUMABLE_CLOSE_CODE


def test_a_non_resumable_invalid_session_identifies_afresh() -> None:
    first = FakeSocket([hello(), ready(seq=5), {"op": gw.OP_INVALID_SESSION, "d": False}])
    second = FakeSocket([hello()])
    harness = Harness([first, second])
    harness.run()
    assert second.sent[0]["op"] == gw.OP_IDENTIFY
    assert any(gw.INVALID_SESSION_MIN_SECONDS <= s <= gw.INVALID_SESSION_MAX_SECONDS for s in harness.slept)


def test_op7_reconnect_resumes() -> None:
    first = FakeSocket([hello(), ready(seq=3), {"op": gw.OP_RECONNECT, "d": None}])
    second = FakeSocket([hello()])
    harness = Harness([first, second])
    harness.run()
    assert second.sent[0]["op"] == gw.OP_RESUME


def test_server_heartbeat_request_is_answered_with_the_last_seq() -> None:
    socket = FakeSocket([hello(), ready(seq=8), {"op": gw.OP_HEARTBEAT, "d": None}])
    harness = Harness([socket])
    harness.run()
    assert {"op": gw.OP_HEARTBEAT, "d": 8} in socket.sent


def test_an_unacked_heartbeat_closes_the_zombie_connection() -> None:
    socket = FakeSocket([])
    state = discord_gateway.GatewayState(heartbeat_acked=False)

    async def run() -> None:
        await discord_gateway._heartbeat(socket, state, 0.001, lambda: 0.0)  # noqa: SLF001

    asyncio.run(run())
    assert socket.closed_with == gw.RESUMABLE_CLOSE_CODE
    assert socket.sent == []


def test_heartbeat_sends_seq_and_waits_for_ack() -> None:
    socket = FakeSocket([])
    state = discord_gateway.GatewayState(seq=4)

    async def run() -> None:
        task = asyncio.create_task(discord_gateway._heartbeat(socket, state, 0.01, lambda: 0.0))  # noqa: SLF001
        await asyncio.sleep(0.005)
        task.cancel()

    asyncio.run(run())
    assert socket.sent == [{"op": gw.OP_HEARTBEAT, "d": 4}]
    assert state.heartbeat_acked is False


def test_a_rejected_token_is_an_auth_error_not_a_network_error() -> None:
    harness = Harness([], [TransportResponse(401, {"message": "401: Unauthorized"})])
    harness.run()
    assert harness.degraded == [gw.ERROR_AUTH]
    assert harness.slept == [gw.AUTH_RETRY_SECONDS]


def test_close_4004_is_an_auth_error() -> None:
    socket = FakeSocket([hello()], then=ClosedByPeer(gw.CLOSE_AUTH_FAILED))
    harness = Harness([socket])
    harness.run()
    assert gw.ERROR_AUTH in harness.degraded


def test_close_4014_reports_the_missing_intent_and_falls_back_to_base_intents() -> None:
    first = FakeSocket([hello()], then=ClosedByPeer(gw.CLOSE_DISALLOWED_INTENTS))
    second = FakeSocket([hello()])
    harness = Harness([first, second])
    harness.run()
    assert harness.degraded[0] == gw.ERROR_INTENT
    assert second.sent[0]["d"]["intents"] == gw.BASE_INTENTS


def test_unreachable_network_is_reported_as_network_unreachable() -> None:
    class Unreachable(Harness):
        async def connect(self, url: str) -> FakeSocket:
            self.stopping.set()
            raise TimeoutError()

    harness = Unreachable([])
    harness.run()
    assert harness.degraded == [gw.ERROR_NETWORK]


def test_the_same_failure_is_reported_once_until_the_link_recovers() -> None:
    sockets = [FakeSocket([hello()], then=TimeoutError()) for _ in range(3)]
    harness = Harness(sockets)
    harness.run()
    assert harness.degraded.count(gw.ERROR_NETWORK) == 1


def test_backoff_grows_exponentially_and_is_capped() -> None:
    assert gw.backoff_seconds(0, lambda: 1.0) == gw.BACKOFF_BASE_SECONDS
    assert gw.backoff_seconds(3, lambda: 1.0) == 8 * gw.BACKOFF_BASE_SECONDS
    assert gw.backoff_seconds(30, lambda: 1.0) == gw.BACKOFF_MAX_SECONDS
    assert gw.backoff_seconds(5, lambda: 0.0) == gw.BACKOFF_BASE_SECONDS


def test_close_code_classification() -> None:
    assert gw.classify_close(4000) is gw.CloseAction.RESUME
    assert gw.classify_close(None) is gw.CloseAction.RESUME
    assert gw.classify_close(gw.CLOSE_SESSION_TIMED_OUT) is gw.CloseAction.REIDENTIFY
    assert gw.classify_close(gw.CLOSE_INVALID_INTENTS) is gw.CloseAction.FATAL


def test_network_error_classification_is_by_kind() -> None:
    assert net_proxy.is_network_error(TimeoutError())
    assert net_proxy.is_network_error(ConnectionResetError())

    class ConnectError(Exception):
        pass

    class TransportError(Exception):
        pass

    class FakeHttpxConnectError(ConnectError, TransportError):
        pass

    assert net_proxy.is_network_error(FakeHttpxConnectError())
    assert not net_proxy.is_network_error(ValueError("bad json"))
