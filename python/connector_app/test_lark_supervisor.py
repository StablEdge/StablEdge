"""Multiple Lark accounts: one inbound worker process each, supervised by the connector (Q148)."""

import asyncio
import io
import json
from typing import Any

from connector_app import lark_supervisor, lark_worker
from connector_app import main as connector_main
from connector_app.main import Connector
from connector_app.providers.lark import LarkAdapter
from connector_app.transport import InMemoryTransport

SETTLE_ROUNDS = 20


class FakeStdin:
    def __init__(self, worker: "FakeWorker") -> None:
        self.written = b""
        self.closed = False
        self._worker = worker

    def write(self, data: bytes) -> None:
        self.written += data

    async def drain(self) -> None:
        return None

    def close(self) -> None:
        # A real worker exits on stdin EOF; mirror that so `_reclaim` sees it go.
        self.closed = True
        self._worker.exit()


class FakeWorker:
    """Stands in for one ``lark_worker`` child: scripted stdout lines, exits on stdin close."""

    def __init__(self, lines: list[dict[str, object] | str], *, crash: bool = False) -> None:
        self.stdout = asyncio.StreamReader()
        self.stdin = FakeStdin(self)
        self.killed = False
        self._exited = asyncio.Event()
        for line in lines:
            text = line if isinstance(line, str) else json.dumps(line)
            self.stdout.feed_data((text + "\n").encode())
        if crash:
            self.stdout.feed_eof()

    def exit(self) -> None:
        if not self.stdout.at_eof():
            self.stdout.feed_eof()
        self._exited.set()

    def kill(self) -> None:
        self.killed = True
        self.exit()

    async def wait(self) -> int:
        await self._exited.wait()
        return 0

    @property
    def app_id(self) -> str:
        return json.loads(self.stdin.written)["app_id"]


def event(text: str) -> dict[str, object]:
    return {
        "type": "event",
        "payload": {
            "message": {
                "message_id": f"om-{text}",
                "chat_id": "oc-1",
                "chat_type": "p2p",
                "message_type": "text",
                "content": json.dumps({"text": text}),
            },
            "sender": {"sender_type": "user", "sender_id": {"open_id": "ou-9"}},
        },
    }


def lark_accounts(*ids: str) -> dict[str, object]:
    return {"accounts": [{"provider": "lark", "account_id": app, "secret": f"secret-{app}"} for app in ids]}


def frames(stream: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in stream.getvalue().splitlines() if line]


async def settle() -> None:
    for _ in range(SETTLE_ROUNDS):
        await asyncio.sleep(0)


def install(monkeypatch, scripts: dict[str, dict[str, Any]]) -> tuple[io.StringIO, list[FakeWorker]]:
    """Capture the Host stdout and hand out one scripted worker per spawn, in start order."""
    stream = io.StringIO()
    monkeypatch.setattr(connector_main.sys, "stdout", stream)
    spawned: list[FakeWorker] = []
    order = list(scripts)

    async def spawn() -> FakeWorker:
        script = scripts[order[len(spawned) % len(order)]]
        worker = FakeWorker(script["lines"], crash=script.get("crash", False))
        spawned.append(worker)
        return worker

    monkeypatch.setattr(lark_supervisor, "spawn_worker", spawn)

    async def identity_known(_self: LarkAdapter) -> bool:
        return True

    # Each account also fetches its bot identity (`/bot/v3/info`, Q118); that has its own tests
    # (test_lark_identity). Here it must not add connector-wide statuses to the per-account ones.
    monkeypatch.setattr(LarkAdapter, "load_bot_identity", identity_known)
    return stream, spawned


def test_each_lark_account_gets_its_own_inbound_connection(monkeypatch) -> None:
    stream, spawned = install(
        monkeypatch,
        {
            "app-a": {"lines": [{"type": "connected"}, event("from-a")]},
            "app-b": {"lines": [{"type": "connected"}, event("from-b")]},
        },
    )

    async def scenario() -> None:
        connector = Connector(InMemoryTransport())
        connector.start(lark_accounts("app-a", "app-b"))
        await settle()
        await connector.stop()

    asyncio.run(scenario())
    # One worker per account, each handed its own credentials over stdin (never argv/env).
    assert sorted(worker.app_id for worker in spawned) == ["app-a", "app-b"]
    inbound = [frame["payload"] for frame in frames(stream) if frame["kind"] == "inbound"]
    assert sorted((item["account_id"], item["message"]["text"]) for item in inbound) == [
        ("app-a", "from-a"),
        ("app-b", "from-b"),
    ]
    assert not [frame for frame in frames(stream) if frame["payload"].get("state") == "degraded"]


def test_a_crashed_worker_degrades_only_its_own_account(monkeypatch) -> None:
    stream, spawned = install(
        monkeypatch,
        {
            "app-a": {"lines": [{"type": "connected"}], "crash": True},
            "app-b": {"lines": [{"type": "connected"}, event("still-here")]},
        },
    )

    async def scenario() -> None:
        connector = Connector(InMemoryTransport())
        connector.start(lark_accounts("app-a", "app-b"))
        await settle()
        await connector.stop()

    asyncio.run(scenario())
    statuses = [frame["payload"] for frame in frames(stream) if frame["kind"] == "status"]
    degraded = [status for status in statuses if status["state"] == "degraded"]
    assert degraded == [
        {
            "state": "degraded",
            "protocol_version": "1.0",
            "provider": "lark",
            "account_id": "app-a",
            "error_code": lark_supervisor.INBOUND_FAILED,
        }
    ]
    inbound = [frame["payload"] for frame in frames(stream) if frame["kind"] == "inbound"]
    assert [item["account_id"] for item in inbound] == ["app-b"]
    # The crashed worker was not restarted yet: the backoff sleep is cut short by stop().
    assert len(spawned) == 2


def test_stop_reclaims_every_worker(monkeypatch) -> None:
    _, spawned = install(
        monkeypatch,
        {"app-a": {"lines": [{"type": "connected"}]}, "app-b": {"lines": [{"type": "connected"}]}},
    )

    async def scenario() -> None:
        connector = Connector(InMemoryTransport())
        connector.start(lark_accounts("app-a", "app-b"))
        await settle()
        await connector.stop()

    asyncio.run(scenario())
    assert len(spawned) == 2
    # stdin closed is the worker's exit signal; a wait()-ed exit means nothing is left behind.
    assert all(worker.stdin.closed for worker in spawned)
    assert all(worker._exited.is_set() for worker in spawned)


def test_worker_output_never_reaches_the_host_stream_verbatim(monkeypatch) -> None:
    stream, _ = install(
        monkeypatch,
        {
            "app-a": {
                "lines": [
                    "[Lark] [INFO] connected to wss://example.invalid",
                    "not json at all",
                    {"type": "frame", "kind": "status", "payload": {"state": "healthy"}},
                    {"type": "error", "code": "SOMETHING_ELSE"},
                    event("ok"),
                ],
                "crash": True,
            }
        },
    )

    async def scenario() -> None:
        connector = Connector(InMemoryTransport())
        connector.start(lark_accounts("app-a"))
        await settle()
        await connector.stop()

    asyncio.run(scenario())
    raw = stream.getvalue()
    assert "[Lark]" not in raw and "not json" not in raw and "SOMETHING_ELSE" not in raw
    emitted = frames(stream)
    assert all(set(frame) == {"schema_version", "kind", "payload"} for frame in emitted)
    assert [frame["kind"] for frame in emitted] == ["inbound", "status"]
    # An unknown code from the worker is not passed through: it becomes the generic failure.
    assert emitted[1]["payload"]["error_code"] == lark_supervisor.INBOUND_FAILED


def run_supervise(workers: list[FakeWorker], *, stopping: asyncio.Event | None = None) -> list[tuple[str, Any]]:
    reports: list[tuple[str, Any]] = []
    sleeps: list[float] = []

    async def scenario() -> None:
        queue = list(workers)

        async def spawn() -> FakeWorker:
            return queue.pop(0)

        async def sleep(seconds: float) -> None:
            sleeps.append(seconds)

        await lark_supervisor.supervise(
            app_id="app",
            app_secret="s",
            forward=lambda _payload: None,
            report=lambda state, code: reports.append((state, code)),
            sleep=sleep,
            stopping=stopping or asyncio.Event(),
            spawn=spawn,
        )

    asyncio.run(scenario())
    return reports + [("sleep", value) for value in sleeps]


def test_restarts_are_bounded_and_back_off() -> None:
    async def build() -> list[FakeWorker]:
        return [FakeWorker([], crash=True) for _ in range(lark_supervisor.MAX_RESTART_ATTEMPTS + 1)]

    workers = asyncio.run(build())
    result = run_supervise(workers)
    degraded = [entry for entry in result if entry[0] == "degraded"]
    assert len(degraded) == lark_supervisor.MAX_RESTART_ATTEMPTS + 1
    sleeps = [entry[1] for entry in result if entry[0] == "sleep"]
    assert sleeps == list(lark_supervisor.RESTART_BACKOFF_SECONDS[: lark_supervisor.MAX_RESTART_ATTEMPTS])


def test_a_missing_sdk_is_reported_once_and_not_retried() -> None:
    async def build() -> list[FakeWorker]:
        return [FakeWorker([{"type": "error", "code": lark_supervisor.SDK_MISSING}], crash=True)]

    result = run_supervise(asyncio.run(build()))
    assert result == [("degraded", lark_supervisor.SDK_MISSING)]


def test_a_connection_that_came_up_resets_the_restart_budget() -> None:
    async def build() -> list[FakeWorker]:
        flaky = [
            FakeWorker([{"type": "connected"}], crash=True) for _ in range(lark_supervisor.MAX_RESTART_ATTEMPTS + 2)
        ]
        return [*flaky, FakeWorker([], crash=True), FakeWorker([], crash=True), FakeWorker([], crash=True)]

    result = run_supervise(asyncio.run(build()))
    # Each connected run starts over at the shortest backoff instead of exhausting the budget.
    sleeps = [entry[1] for entry in result if entry[0] == "sleep"]
    first = lark_supervisor.RESTART_BACKOFF_SECONDS[0]
    assert sleeps[: lark_supervisor.MAX_RESTART_ATTEMPTS + 2] == [first] * (lark_supervisor.MAX_RESTART_ATTEMPTS + 2)
    assert ("healthy", None) in result


def test_a_tap_warning_degrades_the_account_without_restarting_the_worker() -> None:
    tap = lark_worker.LARK_BOT_SENDER_TAP_UNAVAILABLE
    forwarded: list[dict[str, object]] = []
    reports: list[tuple[str, Any]] = []
    sleeps: list[float] = []

    async def scenario() -> int:
        stopping = asyncio.Event()
        worker = FakeWorker(
            [
                {"type": "connected"},
                {"type": "warning", "code": tap},
                {"type": "warning", "code": "SOMETHING_ELSE"},
                event("after-warning"),
                # The SDK reconnected on its own: the account stays degraded with the warning.
                {"type": "connected"},
            ]
        )
        spawned = [worker]

        async def spawn() -> FakeWorker:
            return spawned.pop(0)

        async def sleep(seconds: float) -> None:
            sleeps.append(seconds)

        task = asyncio.create_task(
            lark_supervisor.supervise(
                app_id="app",
                app_secret="s",
                forward=forwarded.append,
                report=lambda state, code: reports.append((state, code)),
                sleep=sleep,
                stopping=stopping,
                spawn=spawn,
            )
        )
        await settle()
        stopping.set()
        worker.exit()
        await task
        return len(spawned)

    left = asyncio.run(scenario())
    assert reports == [("healthy", None), ("degraded", tap), ("degraded", tap)]
    # The connection kept delivering after the warning, and nothing was restarted.
    assert len(forwarded) == 1
    assert sleeps == []
    assert left == 0


def test_the_worker_reports_the_tap_warning_without_exiting(monkeypatch) -> None:
    lines: list[dict[str, object]] = []

    class FakeConnection:
        def __init__(self, **kwargs: Any) -> None:
            self._on_error = kwargs["on_error"]

        def start(self) -> None:
            self._on_error(lark_worker.LARK_BOT_SENDER_TAP_UNAVAILABLE)
            self._on_error("CHANNEL_PROVIDER_LARK_CONNECT_FAILED")

    monkeypatch.setattr(lark_worker, "LarkLongConnection", FakeConnection)
    monkeypatch.setattr(lark_worker, "_write", lines.append)
    monkeypatch.setattr(
        lark_worker.threading, "Thread", lambda **_kwargs: type("T", (), {"start": lambda self: None})()
    )
    code = asyncio.run(lark_worker._serve("app", "s"))
    assert lines == [
        {"type": "warning", "code": lark_worker.LARK_BOT_SENDER_TAP_UNAVAILABLE},
        {"type": "error", "code": "CHANNEL_PROVIDER_LARK_CONNECT_FAILED"},
    ]
    # Only the error ended the worker.
    assert code == lark_worker.EXIT_FAILED


def test_a_worker_that_cannot_start_degrades_its_account() -> None:
    reports: list[tuple[str, Any]] = []

    async def scenario() -> None:
        stopping = asyncio.Event()

        async def spawn() -> FakeWorker:
            raise FileNotFoundError("no interpreter")

        async def sleep(_seconds: float) -> None:
            stopping.set()

        await lark_supervisor.supervise(
            app_id="app",
            app_secret="s",
            forward=lambda _payload: None,
            report=lambda state, code: reports.append((state, code)),
            sleep=sleep,
            stopping=stopping,
            spawn=spawn,
        )

    asyncio.run(scenario())
    assert reports == [("degraded", lark_supervisor.INBOUND_FAILED)]


def test_the_real_worker_entry_answers_on_its_private_pipe() -> None:
    """Starts the actual worker process (no SDK needed: it is fed an unreadable credential)."""

    async def scenario() -> tuple[dict[str, object], int]:
        process = await lark_supervisor.spawn_worker()
        assert process.stdin is not None and process.stdout is not None
        process.stdin.write(b"not-a-credential\n")
        await process.stdin.drain()
        line = await asyncio.wait_for(process.stdout.readline(), timeout=30)
        return json.loads(line), await asyncio.wait_for(process.wait(), timeout=30)

    message, code = asyncio.run(scenario())
    assert message == {"type": "error", "code": lark_worker.CREDENTIALS_UNREADABLE}
    assert code == lark_worker.EXIT_FAILED


def test_worker_command_reruns_a_frozen_build_with_the_flag(monkeypatch) -> None:
    monkeypatch.setattr(lark_worker.sys, "frozen", True, raising=False)
    monkeypatch.setattr(lark_worker.sys, "executable", "channel-connector.exe")
    assert lark_worker.worker_command() == ["channel-connector.exe", lark_worker.WORKER_FLAG]
    monkeypatch.delattr(lark_worker.sys, "frozen")
    assert lark_worker.worker_command()[-2:] == ["-m", lark_worker.WORKER_MODULE]
    assert lark_worker.requested([lark_worker.WORKER_FLAG])
    assert not lark_worker.requested([])
