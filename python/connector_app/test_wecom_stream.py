"""WeCom long connection loop with a scripted socket: auth vs network errors, backoff, heartbeat."""

import asyncio
import json

import pytest

from connector_app.providers.wecom_constants import MAX_AUTH_FAILURES, RECONNECT_MAX_S
from connector_app.providers.wecom_session import WecomSession
from connector_app.wecom_stream import backoff_delay, stream_wecom


class ScriptedSocket:
    """Answers subscribe with ``subscribe_errcode``; pings with ``pong``; then plays ``frames``."""

    def __init__(
        self, *, subscribe_errcode: int = 0, frames: list[dict[str, object]] | None = None, pong: bool = True
    ) -> None:
        self.inbox: asyncio.Queue[str | None] = asyncio.Queue()
        self.sent: list[dict[str, object]] = []
        self.subscribe_errcode = subscribe_errcode
        self.frames = frames or []
        self.pong = pong
        self.closed = False

    async def send(self, message: str) -> None:
        frame = json.loads(message)
        self.sent.append(frame)
        if frame["cmd"] == "aibot_subscribe":
            await self.inbox.put(json.dumps({"headers": frame["headers"], "errcode": self.subscribe_errcode}))
            if self.subscribe_errcode == 0:
                for item in self.frames:
                    await self.inbox.put(json.dumps(item))
        elif frame["cmd"] == "ping" and self.pong:
            await self.inbox.put(json.dumps({"headers": frame["headers"], "errcode": 0}))

    async def recv(self) -> str:
        item = await self.inbox.get()
        if item is None:
            raise ConnectionResetError()
        return item

    async def close(self) -> None:
        self.closed = True


class Harness:
    def __init__(self, sockets: list[object], *, stop_after_sleeps: int = 10) -> None:
        self.sockets = sockets
        self.dialed = 0
        self.forwarded: list[dict[str, object]] = []
        self.degraded: list[str] = []
        self.recovered = 0
        self.sleeps: list[float] = []
        self.stopping = asyncio.Event()
        self.stop_after_sleeps = stop_after_sleeps

    async def connect(self, url: str) -> object:
        assert url.startswith("wss://openws.work.weixin.qq.com")
        self.dialed += 1
        item = self.sockets.pop(0) if self.sockets else OSError("no route")
        if isinstance(item, BaseException):
            raise item
        return item

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        if len(self.sleeps) >= self.stop_after_sleeps or not self.sockets:
            self.stopping.set()

    async def run(self, *, heartbeat_s: float = 30.0, timeout: float = 2.0) -> None:
        await asyncio.wait_for(
            stream_wecom(
                WecomSession(ack_timeout=0.05),
                bot_id="bot-id",
                secret="s3cret",
                forward=self.forwarded.append,
                degrade=self.degraded.append,
                recover=self._recover,
                sleep=self.sleep,
                stopping=self.stopping,
                connect=self.connect,  # type: ignore[arg-type]
                heartbeat_s=heartbeat_s,
            ),
            timeout=timeout,
        )

    def _recover(self) -> None:
        self.recovered += 1


def test_backoff_doubles_from_one_second_and_caps_at_thirty() -> None:
    assert [backoff_delay(n) for n in (1, 2, 3, 4, 5, 6, 7)] == [1, 2, 4, 8, 16, 30, 30]
    assert backoff_delay(50) == RECONNECT_MAX_S


def test_subscribe_sends_bot_id_and_secret_then_forwards_callbacks() -> None:
    callback = {"cmd": "aibot_msg_callback", "headers": {"req_id": "r1"}, "body": {"msgid": "m1"}}
    socket = ScriptedSocket(frames=[callback])

    async def scenario() -> Harness:
        harness = Harness([socket])
        task = asyncio.create_task(harness.run())
        while not harness.forwarded:
            await asyncio.sleep(0.01)
        socket.inbox.put_nowait(None)  # drop the socket
        await task
        return harness

    harness = asyncio.run(scenario())
    assert socket.sent[0]["body"] == {"bot_id": "bot-id", "secret": "s3cret"}
    assert harness.forwarded == [callback]
    assert socket.closed
    # A drop after a good subscribe is routine: redial after the base delay, report nothing.
    assert harness.degraded == []
    assert harness.sleeps == [1.0]


def test_a_refused_subscribe_is_a_credential_error_not_a_network_one() -> None:
    harness = Harness([ScriptedSocket(subscribe_errcode=40001)], stop_after_sleeps=1)
    asyncio.run(harness.run())
    assert harness.degraded == ["CHANNEL_PROVIDER_AUTH_FAILED"]
    assert harness.sleeps == [1.0]


def test_an_unreachable_endpoint_is_a_network_error_with_exponential_backoff() -> None:
    harness = Harness([OSError("dns"), OSError("dns"), OSError("dns"), ScriptedSocket()], stop_after_sleeps=3)
    asyncio.run(harness.run())
    assert harness.degraded == ["CHANNEL_PROVIDER_NETWORK_UNREACHABLE"] * 3
    assert harness.sleeps == [1.0, 2.0, 4.0]


def test_recovery_after_a_reported_failure_clears_the_status() -> None:
    good = ScriptedSocket()

    async def scenario() -> Harness:
        harness = Harness([OSError("dns"), good])
        task = asyncio.create_task(harness.run())
        while not harness.recovered:
            await asyncio.sleep(0.01)
        harness.stopping.set()
        good.inbox.put_nowait(None)
        await task
        return harness

    harness = asyncio.run(scenario())
    assert harness.recovered == 1


def test_repeated_credential_refusals_park_instead_of_hammering() -> None:
    sockets: list[object] = [ScriptedSocket(subscribe_errcode=40001) for _ in range(MAX_AUTH_FAILURES)]
    harness = Harness(sockets, stop_after_sleeps=MAX_AUTH_FAILURES)
    asyncio.run(harness.run())
    assert harness.sleeps[:-1] == [backoff_delay(n) for n in range(1, MAX_AUTH_FAILURES)]
    assert harness.sleeps[-1] >= 60 * 60


def test_disconnected_event_stops_reconnecting() -> None:
    kicked = {
        "cmd": "aibot_event_callback",
        "headers": {"req_id": "e1"},
        "body": {"event": {"eventtype": "disconnected_event"}},
    }
    harness = Harness([ScriptedSocket(frames=[kicked]), ScriptedSocket()])
    asyncio.run(harness.run())
    assert harness.degraded == ["CHANNEL_PROVIDER_WECOM_SUPERSEDED"]
    assert harness.dialed == 1


def test_unanswered_heartbeats_drop_the_socket() -> None:
    silent = ScriptedSocket(pong=False)
    harness = Harness([silent], stop_after_sleeps=1)
    asyncio.run(harness.run(heartbeat_s=0.01))
    pings = [frame for frame in silent.sent if frame["cmd"] == "ping"]
    assert len(pings) >= 2
    assert silent.closed


def test_secret_never_reaches_stderr(capsys: pytest.CaptureFixture[str]) -> None:
    harness = Harness([ScriptedSocket(subscribe_errcode=40001)], stop_after_sleeps=1)
    asyncio.run(harness.run())
    assert "s3cret" not in capsys.readouterr().err
