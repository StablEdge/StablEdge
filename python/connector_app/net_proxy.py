"""One account's outbound network route: explicit proxy, or whatever the system says.

Kept in one module on purpose — providers never read proxy settings themselves. They get a
ready transport (``httpx_options``) and a socket factory argument (``websocket_proxy``) and
classify their failures with ``is_network_error``. The Host already validated the URL when
it was saved (``channel::proxy_url``); the checks here are the connector's own defence and
the place where a missing SOCKS backend is noticed.

Precedence: an explicit ``proxy_url`` beats the system proxy. With none set, both httpx
(``trust_env``) and websockets (``proxy=True``) read ``HTTP(S)_PROXY`` / ``ALL_PROXY`` and,
on Windows, the Internet Settings registry key, so "follow the system" needs no code here.
"""

import importlib.util
import socket
from urllib.parse import urlsplit

#: Schemes we accept; anything else is refused rather than guessed at.
SCHEME_HTTP = "http"
SCHEME_HTTPS = "https"
SCHEME_SOCKS5 = "socks5"
ALLOWED_SCHEMES = frozenset({SCHEME_HTTP, SCHEME_HTTPS, SCHEME_SOCKS5})
#: Modules that make SOCKS work for httpx and websockets respectively.
HTTPX_SOCKS_MODULE = "socksio"
WEBSOCKETS_SOCKS_MODULE = "python_socks"
PROXY_URL_INVALID = "CHANNEL_PROXY_URL_INVALID"
MAX_PROXY_URL_CHARS = 512


class ProxyConfigError(ValueError):
    """The configured proxy cannot be used; ``str(error)`` is the error code."""


def parse_proxy_url(raw: object) -> str | None:
    """Normalised proxy URL, ``None`` for "follow the system", or :class:`ProxyConfigError`.

    Credentials in the URL are refused: they would sit in plain config and travel through the
    start frame, and the Host refuses them at save time for the same reason.
    """
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ProxyConfigError(PROXY_URL_INVALID)
    value = raw.strip()
    if not value:
        return None
    if len(value) > MAX_PROXY_URL_CHARS:
        raise ProxyConfigError(PROXY_URL_INVALID)
    try:
        parts = urlsplit(value)
        port = parts.port
    except ValueError as error:
        raise ProxyConfigError(PROXY_URL_INVALID) from error
    if parts.scheme.lower() not in ALLOWED_SCHEMES or not parts.hostname:
        raise ProxyConfigError(PROXY_URL_INVALID)
    if parts.username is not None or parts.password is not None:
        raise ProxyConfigError(PROXY_URL_INVALID)
    if parts.scheme.lower() == SCHEME_SOCKS5 and not _socks_available():
        raise ProxyConfigError(PROXY_URL_INVALID)
    host = parts.hostname
    netloc = f"[{host}]" if ":" in host else host
    if port is not None:
        netloc = f"{netloc}:{port}"
    return f"{parts.scheme.lower()}://{netloc}"


def describe(proxy_url: str | None) -> str:
    """``scheme://host`` for logs — never the port-and-path detail, never credentials."""
    if not proxy_url:
        return "system"
    parts = urlsplit(proxy_url)
    return f"{parts.scheme}://{parts.hostname or ''}"


def httpx_options(proxy_url: str | None) -> dict[str, object]:
    """Keyword arguments for ``httpx.AsyncClient``."""
    if proxy_url:
        return {"proxy": proxy_url, "trust_env": False}
    return {"trust_env": True}


def websocket_proxy(proxy_url: str | None) -> str | bool:
    """The ``proxy`` argument for ``websockets.connect`` (``True`` = system proxy)."""
    return proxy_url or True


async def open_websocket(url: str, proxy_url: str | None, **options: object) -> object:
    """``websockets.connect`` through the account's route; ``options`` pass straight through."""
    # Imported lazily so the module stays importable in a minimal environment.
    import websockets

    return await websockets.connect(url, proxy=websocket_proxy(proxy_url), **options)  # type: ignore[arg-type]


def is_network_error(error: BaseException) -> bool:
    """Could not reach the service at all, as opposed to the service refusing us.

    The difference is what the user sees: "network unreachable, check the proxy" versus
    "token rejected". Matching by class name keeps httpx / websockets imports lazy.
    """
    if isinstance(error, TimeoutError | ConnectionError | socket.gaierror):
        return True
    if isinstance(error, OSError):
        return True
    names = {cls.__name__ for cls in type(error).__mro__}
    return bool(names & _NETWORK_ERROR_NAMES)


_NETWORK_ERROR_NAMES = frozenset(
    {
        "TransportError",  # httpx: ConnectError, ConnectTimeout, ProxyError, ReadError…
        "TimeoutException",
        "ProxyError",
        "InvalidProxyMessage",
        "InvalidProxyStatus",
        "InvalidHandshake",
        "ConnectionClosedError",
    }
)


def _socks_available() -> bool:
    return all(importlib.util.find_spec(name) is not None for name in (HTTPX_SOCKS_MODULE, WEBSOCKETS_SOCKS_MODULE))
