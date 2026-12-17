"""Route every upstream HTTP request of the core through the injected transport.

Design §8.3.1 / §8.3.5: the core never connects anywhere itself. The provider
SDKs and MH's own code build ``httpx`` clients in many places; instead of
threading a transport through each of them, the component installs one hook
on ``httpx.AsyncClient`` / ``httpx.Client`` construction that is active only
inside the core's own tasks (a :class:`contextvars.ContextVar` set by
:mod:`.core`). Clients the sidecar builds outside the core are untouched.

Inside the core every client gets a :class:`_CoreAsyncTransport` wrapping the
sidecar's transport:

* the key placeholder (:mod:`.host`) is looked up in the headers described by
  ``auth_styles.yaml``, removed, and ``request.extensions["stabledge.upstream_auth"]
  = {"key_ref", "auth_style"}`` is set; requests without a placeholder carry no
  extension (keyless);
* a placeholder anywhere else (another header, the URL) refuses the request:
  the host could not fill it and it must not leave the process;
* closing a client never closes the shared sidecar transport.

Sync clients (ASR adapters run them in worker threads) are bridged onto the
core's event loop.

Host denials (aligned with Me / desktop 12-11): the sidecar transport refuses a
request by raising ``UpstreamDenied`` (an ``httpx.ProxyError``) with
``.denied = True``, ``.retryable = False``, ``.code`` and an optional
``.origin``. The component never imports that class; any exception on the
cause / context chain with ``denied is True`` counts (:func:`denial_of`). The
code prefix means nothing: retryable ``UPSTREAM_CONNECT_FAILED`` /
``UPSTREAM_TIMEOUT`` errors also carry ``UPSTREAM_*`` codes. Each public call carries a :class:`DenialLedger`
so :mod:`.core` can report the denial instead of the retryable connection
error MH's own mapping turns it into, and a repeated request to an origin
that was already refused within the same call fails at once (SDK retries,
key failover) without asking the host again.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import ipaddress
import threading
from collections.abc import Mapping
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Final

import httpx
import yaml

from stabledge_mh.lite.component.host import KEY_PLACEHOLDER_PREFIX, key_ref_of_placeholder
from stabledge_mh.lite.upstream_denial import DENIAL_FALLBACK_CODE, UpstreamDenial, denial_of
from stabledge_mh.lite.usage_context import UpstreamAttemptCounter, current_attempt_counter

#: ``httpx.Request.extensions`` key read by the sidecar transport (§8.1.2).
UPSTREAM_AUTH_EXT: Final[str] = "stabledge.upstream_auth"
#: ``.code`` of the transport error raised when a placeholder sits where no
#: auth style puts a key.
AUTH_PLACEMENT_UNSUPPORTED: Final[str] = "UPSTREAM_AUTH_PLACEMENT_UNSUPPORTED"
#: Programming error, not a denial (so not ``UPSTREAM_*``).
SYNC_ON_LOOP_THREAD: Final[str] = "ME_CORE_SYNC_ON_LOOP_THREAD"
ORIGIN_NOT_TRUSTED: Final[str] = "ORIGIN_NOT_TRUSTED"
#: The call's upstream request cap is used up (not a host denial: ``denied`` is
#: false, so MH's failover runs on and every further request is refused too).
ATTEMPT_LIMIT_REACHED: Final[str] = "UPSTREAM_ATTEMPT_LIMIT_REACHED"
#: Denials that depend only on where a request goes, not on its key: a second
#: request to the same origin within one call is refused without the host.
ORIGIN_SCOPED_DENIALS: Final[frozenset[str]] = frozenset(
    {ORIGIN_NOT_TRUSTED, "UPSTREAM_PUBLIC_ADDRESS", "UPSTREAM_PRIVATE_ADDRESS"}
)

_AUTH_STYLES_FILE = Path(__file__).resolve().parents[1] / "data" / "auth_styles.yaml"


@dataclass(frozen=True, slots=True)
class HeaderStyle:
    auth_style: str
    header: str  # lower case
    prefix: str


@lru_cache(maxsize=1)
def header_styles() -> tuple[HeaderStyle, ...]:
    """Header-placed auth styles from ``auth_styles.yaml`` (the data the host also reads)."""
    document = yaml.safe_load(_AUTH_STYLES_FILE.read_text(encoding="utf-8"))
    styles: list[HeaderStyle] = []
    for name, raw in (document.get("styles") or {}).items():
        if isinstance(raw, Mapping) and raw.get("placement") == "header":
            styles.append(HeaderStyle(str(name), str(raw["name"]).lower(), str(raw["prefix"])))
    return tuple(styles)


class UpstreamRefusedError(httpx.TransportError):
    """Raised before anything is sent; a denial has the host denial's attributes."""

    def __init__(
        self, code: str, message: str, *, origin: str | None = None, denied: bool = True
    ) -> None:
        super().__init__(message)
        self.code = code
        self.origin = origin
        self.denied = denied
        self.retryable = False


_DEFAULT_PORTS: Final[dict[str, int]] = {"http": 80, "https": 443}


def request_origin(url: httpx.URL) -> str:
    """``scheme://host[:port]`` like the host's ``origin::normalize``.

    Lower-case scheme and host, IDNA (punycode) host, no default port, no
    user info, no trailing slash.
    """
    scheme = url.scheme.lower()
    host = url.raw_host.decode("ascii", "replace").lower()
    if ":" in host:  # IPv6 literal, RFC 5952 form like the host's url crate
        with contextlib.suppress(ValueError):
            host = ipaddress.IPv6Address(host).compressed
        host = f"[{host}]"
    port = url.port
    if port is None or port == _DEFAULT_PORTS.get(scheme):
        return f"{scheme}://{host}"
    return f"{scheme}://{host}:{port}"


class DenialLedger:
    """Denials seen during one public call (shared by its tasks and threads)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._first: UpstreamDenial | None = None
        self._by_origin: dict[str, UpstreamDenial] = {}

    @property
    def denial(self) -> UpstreamDenial | None:
        return self._first

    def replay(self, origin: str) -> UpstreamDenial | None:
        with self._lock:
            return self._by_origin.get(origin)

    def record(self, exc: BaseException, origin: str) -> None:
        denial = denial_of(exc)
        if denial is None:
            return
        if denial.code in ORIGIN_SCOPED_DENIALS and denial.origin is None:
            denial = UpstreamDenial(denial.code, denial.message, origin)
        with self._lock:
            if self._first is None:
                self._first = denial
            if denial.code in ORIGIN_SCOPED_DENIALS:
                self._by_origin.setdefault(origin, denial)


_LEDGER: contextvars.ContextVar[DenialLedger | None] = contextvars.ContextVar(
    "stabledge_mh_denial_ledger", default=None
)


def bind_ledger(ledger: DenialLedger) -> None:
    """Set ``ledger`` in the current context (run it inside a call's context copy)."""
    _LEDGER.set(ledger)


def stamp_upstream_auth(request: httpx.Request) -> None:
    """Move the key placeholder from its header into the request extension.

    :raises UpstreamRefusedError: a placeholder is left where no style puts a key.
    """
    found: tuple[str, str] | None = None
    for style in header_styles():
        value = request.headers.get(style.header)
        if value is None or not value.startswith(style.prefix):
            continue
        key_ref = key_ref_of_placeholder(value[len(style.prefix) :])
        if key_ref is None:
            continue
        del request.headers[style.header]
        if found is None:
            found = (key_ref, style.auth_style)
    leftover = KEY_PLACEHOLDER_PREFIX in str(request.url) or any(
        KEY_PLACEHOLDER_PREFIX in value for value in request.headers.values()
    )
    if leftover:
        raise UpstreamRefusedError(
            AUTH_PLACEMENT_UNSUPPORTED,
            "a key placeholder is in a place no auth style describes; request not sent",
        )
    if found is not None:
        request.extensions = {
            **request.extensions,
            UPSTREAM_AUTH_EXT: {"key_ref": found[0], "auth_style": found[1]},
        }


@dataclass(frozen=True, slots=True)
class UpstreamRouting:
    """What the core's tasks route through: the sidecar transport and the core's loop."""

    transport: httpx.AsyncBaseTransport
    loop: asyncio.AbstractEventLoop


_ROUTING: contextvars.ContextVar[UpstreamRouting | None] = contextvars.ContextVar(
    "stabledge_mh_upstream_routing", default=None
)


def current_routing() -> UpstreamRouting | None:
    return _ROUTING.get()


def routed_context(routing: UpstreamRouting) -> contextvars.Context:
    """A copy of the current context with ``routing`` active, for the core's tasks."""
    context = contextvars.copy_context()
    context.run(_ROUTING.set, routing)
    return context


async def _send_routed(
    routing: UpstreamRouting,
    request: httpx.Request,
    ledger: DenialLedger | None,
    attempts: UpstreamAttemptCounter | None,
) -> httpx.Response:
    origin = request_origin(request.url)
    if ledger is not None:
        earlier = ledger.replay(origin)
        if earlier is not None:
            raise UpstreamRefusedError(earlier.code, earlier.message, origin=earlier.origin)
    try:
        stamp_upstream_auth(request)
        if attempts is not None and not attempts.try_add():
            raise UpstreamRefusedError(
                ATTEMPT_LIMIT_REACHED,
                f"the call already sent its {attempts.limit} upstream requests; request not sent",
                denied=False,
            )
        return await routing.transport.handle_async_request(request)
    except Exception as exc:
        if ledger is not None:
            ledger.record(exc, origin)
        raise


class _CoreAsyncTransport(httpx.AsyncBaseTransport):
    def __init__(self, routing: UpstreamRouting) -> None:
        self._routing = routing

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        return await _send_routed(self._routing, request, _LEDGER.get(), current_attempt_counter())

    async def aclose(self) -> None:
        """The sidecar transport is shared and owned by the sidecar; never closed here."""


class _CoreSyncTransport(httpx.BaseTransport):
    """Sync clients in worker threads: run the request on the core's loop, buffered."""

    def __init__(self, routing: UpstreamRouting) -> None:
        self._routing = routing

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        loop = self._routing.loop
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:  # would deadlock: the loop waits for this very call
            raise UpstreamRefusedError(
                SYNC_ON_LOOP_THREAD,
                "a sync HTTP client was used on the core's event loop thread",
                denied=False,
            )
        request.read()  # a sync body becomes bytes, which async transports can send
        ledger = _LEDGER.get()  # this thread's context (executor calls copy it)
        attempts = current_attempt_counter()
        future = asyncio.run_coroutine_threadsafe(self._send(request, ledger, attempts), loop)
        return future.result()

    async def _send(
        self,
        request: httpx.Request,
        ledger: DenialLedger | None,
        attempts: UpstreamAttemptCounter | None,
    ) -> httpx.Response:
        response = await _send_routed(self._routing, request, ledger, attempts)
        try:
            content = await response.aread()
        finally:
            await response.aclose()
        return httpx.Response(
            status_code=response.status_code,
            headers=response.headers,
            content=content,
            extensions={
                key: value for key, value in response.extensions.items() if key != "network_stream"
            },
            request=request,
        )

    def close(self) -> None:
        """Nothing to release; the sidecar transport is not ours."""


_INSTALL_LOCK = threading.Lock()
_installed = False


def _routed_kwargs(kwargs: dict[str, Any], transport: Any) -> dict[str, Any]:
    kwargs["transport"] = transport
    kwargs["mounts"] = None
    kwargs["trust_env"] = False  # environment proxies would add mounts that bypass us
    kwargs.pop("proxy", None)
    return kwargs


def install_client_hook() -> None:
    """Hook ``httpx`` client construction once per process (idempotent).

    Outside the core's tasks the hook does nothing, so the sidecar's own
    clients are built exactly as before.
    """
    global _installed
    with _INSTALL_LOCK:
        if _installed:
            return
        async_init = httpx.AsyncClient.__init__
        sync_init = httpx.Client.__init__

        def routed_async_init(self: httpx.AsyncClient, *args: Any, **kwargs: Any) -> None:
            routing = _ROUTING.get()
            if routing is not None:
                kwargs = _routed_kwargs(kwargs, _CoreAsyncTransport(routing))
            async_init(self, *args, **kwargs)

        def routed_sync_init(self: httpx.Client, *args: Any, **kwargs: Any) -> None:
            routing = _ROUTING.get()
            if routing is not None:
                kwargs = _routed_kwargs(kwargs, _CoreSyncTransport(routing))
            sync_init(self, *args, **kwargs)

        httpx.AsyncClient.__init__ = routed_async_init  # type: ignore[method-assign]
        httpx.Client.__init__ = routed_sync_init  # type: ignore[method-assign]
        _installed = True


__all__ = [
    "ATTEMPT_LIMIT_REACHED",
    "AUTH_PLACEMENT_UNSUPPORTED",
    "DENIAL_FALLBACK_CODE",
    "ORIGIN_NOT_TRUSTED",
    "UPSTREAM_AUTH_EXT",
    "DenialLedger",
    "HeaderStyle",
    "UpstreamDenial",
    "UpstreamRefusedError",
    "UpstreamRouting",
    "bind_ledger",
    "current_routing",
    "denial_of",
    "header_styles",
    "request_origin",
    "install_client_hook",
    "routed_context",
    "stamp_upstream_auth",
]
