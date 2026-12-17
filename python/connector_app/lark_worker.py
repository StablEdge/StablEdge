"""Child-process entry: one Feishu / Lark account's inbound long connection.

Why a process per account: ``lark_oapi.ws.client`` binds its websocket client to an event
loop held in a **module global** (see :mod:`connector_app.providers.lark`). Two clients in one
interpreter share that loop, so the second would drive the first one's loop from the wrong
thread; the connector used to refuse every Lark account after the first one. A separate
interpreter per account gives each SDK copy its own module globals, which is the only
isolation the SDK allows.

Wire contract with :mod:`connector_app.lark_supervisor` (this process's parent):

* stdin, first line — ``{"app_id": ..., "app_secret": ...}``. Credentials never go through
  argv or the environment, where any process listing or crash dump would show them.
* stdin, afterwards — nothing. EOF means the parent is gone or wants us gone: exit at once,
  so a worker can never outlive its connector even if the parent died without cleanup.
* stdout — one JSON object per line: ``{"type": "event", "payload": {...}}`` /
  ``{"type": "connected"}`` / ``{"type": "error", "code": "..."}`` /
  ``{"type": "warning", "code": "..."}``. These lines are private to the parent; only the
  parent ever writes ``protocol/channel-v1`` frames to the Host.

An ``error`` ends the worker; a ``warning`` (:data:`WARNING_CODES`) does not: the connection
keeps running in a reduced mode, so restarting it would only loop on the same warning.

The SDK's own logs are moved to stderr by :class:`LarkLongConnection` exactly as in the
single-process design, so nothing but these lines ever reaches our stdout.

Imports stay light on purpose: the parent starts one of these per account, and pulling in
the connector's control plane here would only slow every start down.
"""

import asyncio
import json
import logging
import sys
import threading
from pathlib import Path

from connector_app.frame_io import force_utf8_stdio
from connector_app.providers.lark import LarkLongConnection
from connector_app.providers.lark_ws import LARK_BOT_SENDER_TAP_UNAVAILABLE

WORKER_FLAG = "--lark-worker"
WORKER_MODULE = "connector_app.lark_worker"
MESSAGE_TYPE = "type"
MESSAGE_EVENT = "event"
MESSAGE_CONNECTED = "connected"
MESSAGE_ERROR = "error"
MESSAGE_WARNING = "warning"
#: Reported by the connection but not fatal to it (Q118: without the raw tap the typed path
#: still delivers messages, other bots are just dropped conservatively). docs/error-codes.md §22.4.
WARNING_CODES = frozenset({LARK_BOT_SENDER_TAP_UNAVAILABLE})
FIELD_PAYLOAD = "payload"
FIELD_CODE = "code"
FIELD_APP_ID = "app_id"
FIELD_APP_SECRET = "app_secret"
#: The worker could not even read its credentials line; the parent reports it as a failure.
CREDENTIALS_UNREADABLE = "CHANNEL_PROVIDER_LARK_INBOUND_FAILED"
#: Logger the SDK writes to (``lark_oapi.core.log``) and the line it logs once a socket is up.
SDK_LOGGER = "Lark"
CONNECTED_LOG_PREFIX = "connected to"
EXIT_OK = 0
EXIT_FAILED = 1


def requested(argv: list[str] | None = None) -> bool:
    """Whether this process was started as a Lark worker (frozen builds re-run themselves)."""
    return WORKER_FLAG in (sys.argv[1:] if argv is None else argv)


def worker_command() -> list[str]:
    """How the parent starts one worker.

    A frozen connector is a single executable with no ``-m``; it is re-run with
    :data:`WORKER_FLAG` and ``main.run`` routes here. From source, the module runs directly.
    """
    if getattr(sys, "frozen", False):
        return [sys.executable, WORKER_FLAG]
    return [sys.executable, "-u", "-m", WORKER_MODULE]


def worker_cwd() -> str | None:
    """From source, ``-m connector_app...`` only resolves from the package's parent directory."""
    if getattr(sys, "frozen", False):
        return None
    return str(Path(__file__).resolve().parent.parent)


def encode_credentials(app_id: str, app_secret: str) -> bytes:
    return (json.dumps({FIELD_APP_ID: app_id, FIELD_APP_SECRET: app_secret}) + "\n").encode("utf-8")


def _read_credentials(line: str) -> tuple[str, str] | None:
    try:
        value = json.loads(line)
    except json.JSONDecodeError:
        return None
    if not isinstance(value, dict):
        return None
    app_id = value.get(FIELD_APP_ID)
    app_secret = value.get(FIELD_APP_SECRET)
    if not isinstance(app_id, str) or not isinstance(app_secret, str) or not app_id:
        return None
    return app_id, app_secret


def _write(message: dict[str, object]) -> None:
    """One line to the parent. Only ever called on the main loop: a single writer."""
    sys.stdout.write(json.dumps(message, separators=(",", ":"), ensure_ascii=False) + "\n")
    sys.stdout.flush()


class _ConnectedSignal(logging.Filter):
    """Turns the SDK's "connected to" log line into a ``connected`` message.

    ``Client.start()`` never returns once connected, so its log line is the only sign the
    socket is up. A *logger* filter (not a handler) on purpose: ``LarkLongConnection``
    replaces the SDK logger's handlers after import, and filters survive that.
    """

    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        super().__init__()
        self._loop = loop

    def filter(self, record: logging.LogRecord) -> bool:
        if record.getMessage().startswith(CONNECTED_LOG_PREFIX):
            try:
                self._loop.call_soon_threadsafe(_write, {MESSAGE_TYPE: MESSAGE_CONNECTED})
            except RuntimeError:
                # The loop already closed: we are exiting, nobody is left to tell.
                pass
        return True


def _wait_for_eof(loop: asyncio.AbstractEventLoop, done: asyncio.Event) -> None:
    # A daemon thread, not ``asyncio.to_thread``: the default executor is joined on loop
    # shutdown, and a read still blocked on stdin would keep an errored worker alive.
    while sys.stdin.readline():
        continue
    try:
        loop.call_soon_threadsafe(done.set)
    except RuntimeError:
        pass


async def _serve(app_id: str, app_secret: str) -> int:
    loop = asyncio.get_running_loop()
    done = asyncio.Event()
    exit_code = EXIT_OK

    def on_event(payload: dict[str, object]) -> None:
        _write({MESSAGE_TYPE: MESSAGE_EVENT, FIELD_PAYLOAD: payload})

    def on_error(error_code: str) -> None:
        nonlocal exit_code
        if error_code in WARNING_CODES:
            _write({MESSAGE_TYPE: MESSAGE_WARNING, FIELD_CODE: error_code})
            return
        _write({MESSAGE_TYPE: MESSAGE_ERROR, FIELD_CODE: error_code})
        exit_code = EXIT_FAILED
        done.set()

    logging.getLogger(SDK_LOGGER).addFilter(_ConnectedSignal(loop))
    LarkLongConnection(app_id=app_id, app_secret=app_secret, loop=loop, on_event=on_event, on_error=on_error).start()
    threading.Thread(target=_wait_for_eof, args=(loop, done), name="lark-worker-stdin", daemon=True).start()
    await done.wait()
    return exit_code


def run_worker() -> int:
    force_utf8_stdio()
    credentials = _read_credentials(sys.stdin.readline())
    if credentials is None:
        _write({MESSAGE_TYPE: MESSAGE_ERROR, FIELD_CODE: CREDENTIALS_UNREADABLE})
        return EXIT_FAILED
    # The SDK thread is a daemon: once this returns, the interpreter exits and takes it along.
    return asyncio.run(_serve(*credentials))


if __name__ == "__main__":
    raise SystemExit(run_worker())
