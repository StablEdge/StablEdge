"""Parent side of the per-account Lark inbound: start, read, restart and reclaim one worker.

Each Lark account gets its own :mod:`connector_app.lark_worker` child process, because the
SDK's module-global event loop allows one long connection per interpreter. :func:`supervise`
is that account's listener coroutine; the connector runs it like any other provider's.

Guarantees this module keeps:

* **Single writer.** The worker's stdout is a private pipe read only here. Its lines are
  parsed and handed to ``forward`` (the connector's normal inbound path, which normalises
  with ``LarkAdapter.normalize`` and writes the frame). Nothing from the worker is copied
  onto the Host's stdout verbatim, so a stray line there cannot desynchronise the Host.
* **Per-account failure.** A worker that dies or reports an error degrades *its* account
  only (the status carries ``account_id``); the other accounts' workers keep running.
* **Bounded restarts.** Unexpected exits are retried :data:`MAX_RESTART_ATTEMPTS` times
  with backoff; a successful connection resets the count. A missing SDK is not retried.
* **Reclaim.** Cancelling :func:`supervise` (connector ``stop``) closes the worker's stdin,
  which the worker treats as "exit now", then escalates to kill after a grace period. If the
  connector itself dies, the worker's stdin hits EOF the same way; on Windows the worker is
  also inside the Host's job object (no breakaway flag is passed), so it dies with the Host.
"""

import asyncio
import contextlib
import json
import sys
from collections.abc import Awaitable, Callable
from typing import Protocol

from connector_app import inbound, lark_worker
from connector_app.no_window import no_window_kwargs

#: A worker died without saying why, could not be started, or sent garbage.
INBOUND_FAILED = "CHANNEL_PROVIDER_LARK_INBOUND_FAILED"
SDK_MISSING = "CHANNEL_PROVIDER_LARK_SDK_MISSING"
#: Codes a worker may report; anything else is treated as :data:`INBOUND_FAILED`.
WORKER_CODE_PREFIX = "CHANNEL_PROVIDER_LARK_"
#: Restarting cannot install a missing SDK.
NON_RETRYABLE = frozenset({SDK_MISSING})
MAX_RESTART_ATTEMPTS = 3
RESTART_BACKOFF_SECONDS = (5.0, 30.0, 120.0)
#: How long a worker gets to exit on its own after its stdin closes, before it is killed.
STOP_GRACE_SECONDS = 2.0
#: A Feishu event line; the adapter caps provider payloads well below this.
MAX_WORKER_LINE_BYTES = 1024 * 1024
STATE_HEALTHY = "healthy"
STATE_DEGRADED = "degraded"


class WorkerProcess(Protocol):
    """The slice of ``asyncio.subprocess.Process`` the supervisor uses (fakeable in tests)."""

    stdin: asyncio.StreamWriter | None
    stdout: asyncio.StreamReader | None

    def kill(self) -> None: ...

    async def wait(self) -> int: ...


SpawnWorker = Callable[[], Awaitable[WorkerProcess]]
#: ``(state, error_code)`` for this one account; the caller binds ``account_id``.
ReportStatus = Callable[[str, str | None], None]


async def spawn_worker() -> WorkerProcess:
    """Start one worker. stderr is inherited so its diagnostics reach the Host's log."""
    command = lark_worker.worker_command()
    return await asyncio.create_subprocess_exec(
        *command,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        cwd=lark_worker.worker_cwd(),
        limit=MAX_WORKER_LINE_BYTES,
        # Without this a console-less connector starting ``python.exe`` would flash a console window.
        **no_window_kwargs(),
    )


def _backoff(failures: int) -> float:
    return RESTART_BACKOFF_SECONDS[min(failures, len(RESTART_BACKOFF_SECONDS) - 1)]


async def supervise(
    *,
    app_id: str,
    app_secret: str,
    forward: inbound.Forward,
    report: ReportStatus,
    sleep: inbound.Sleep,
    stopping: asyncio.Event,
    spawn: SpawnWorker | None = None,
) -> None:
    """Keep one account's worker running until ``stopping`` is set or the task is cancelled."""
    failures = 0
    while not stopping.is_set():
        # Resolved per attempt so tests can swap ``spawn_worker`` on the module.
        connected, error_code = await _run_once(app_id, app_secret, forward, report, spawn or spawn_worker)
        if stopping.is_set():
            return
        if connected:
            failures = 0
        report(STATE_DEGRADED, error_code)
        if error_code in NON_RETRYABLE or failures >= MAX_RESTART_ATTEMPTS:
            _trace(f"account={app_id} inbound gave up after {failures} restart(s): {error_code}")
            return
        await sleep(_backoff(failures))
        failures += 1


async def _run_once(
    app_id: str,
    app_secret: str,
    forward: inbound.Forward,
    report: ReportStatus,
    spawn: SpawnWorker,
) -> tuple[bool, str]:
    """Run one worker to completion: ``(ever connected, why it ended)``."""
    try:
        process = await spawn()
    except OSError:
        _trace(f"account={app_id} could not start an inbound worker")
        return False, INBOUND_FAILED
    connected = False
    error_code = INBOUND_FAILED
    warning: str | None = None
    try:
        if process.stdin is None or process.stdout is None:
            return False, INBOUND_FAILED
        process.stdin.write(lark_worker.encode_credentials(app_id, app_secret))
        await process.stdin.drain()
        while True:
            try:
                raw = await process.stdout.readline()
            except ValueError:
                # Over the line cap: that one line is lost, the connection is not.
                continue
            if not raw:
                break
            message = _parse(raw)
            kind = message.get(lark_worker.MESSAGE_TYPE)
            if kind == lark_worker.MESSAGE_EVENT:
                payload = message.get(lark_worker.FIELD_PAYLOAD)
                if isinstance(payload, dict):
                    forward(payload)
            elif kind == lark_worker.MESSAGE_CONNECTED:
                connected = True
                # A warning outlives the reconnect (docs/error-codes.md §22.4): connected, but reduced.
                if warning is None:
                    report(STATE_HEALTHY, None)
                else:
                    report(STATE_DEGRADED, warning)
            elif kind == lark_worker.MESSAGE_ERROR:
                error_code = _worker_code(message.get(lark_worker.FIELD_CODE))
            elif kind == lark_worker.MESSAGE_WARNING:
                warning = _warn(app_id, message.get(lark_worker.FIELD_CODE), report) or warning
    except (ConnectionError, OSError):
        _trace(f"account={app_id} inbound worker pipe broke")
    finally:
        await _reclaim(process)
    return connected, error_code


def _parse(raw: bytes) -> dict[str, object]:
    try:
        value = json.loads(raw.decode("utf-8", errors="replace"))
    except json.JSONDecodeError:
        return {}
    return value if isinstance(value, dict) else {}


def _warn(app_id: str, code: object, report: ReportStatus) -> str | None:
    """A non-fatal worker warning: degrade this account, keep the worker running.

    Returns the accepted code so a later ``connected`` keeps reporting it. Unknown codes are
    dropped rather than passed through, the same as for errors.
    """
    if not isinstance(code, str) or code not in lark_worker.WARNING_CODES:
        _trace(f"account={app_id} ignored an unknown worker warning")
        return None
    _trace(f"account={app_id} inbound warning {code}")
    report(STATE_DEGRADED, code)
    return code


def _worker_code(code: object) -> str:
    if isinstance(code, str) and code.startswith(WORKER_CODE_PREFIX):
        return code
    return INBOUND_FAILED


async def _reclaim(process: WorkerProcess) -> None:
    """Close stdin (the worker's exit signal), wait briefly, then kill."""
    if process.stdin is not None:
        with contextlib.suppress(Exception):
            process.stdin.close()
    try:
        await asyncio.wait_for(asyncio.shield(process.wait()), timeout=STOP_GRACE_SECONDS)
        return
    except (TimeoutError, asyncio.CancelledError):
        pass
    with contextlib.suppress(ProcessLookupError, OSError):
        process.kill()
    with contextlib.suppress(Exception):
        await process.wait()


def _trace(message: str) -> None:
    # stderr only: stdout is the Host's frame stream.
    print(f"[lark] {message}", file=sys.stderr, flush=True)
