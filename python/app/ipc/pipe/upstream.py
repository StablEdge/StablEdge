"""出口中继的 sidecar 侧：`UpstreamTransport(httpx.AsyncBaseTransport)`（对齐稿 v0.1 §3.4）。

组件的 httpx client 注入它，所有上游请求都经管道 `net.upstream` 交宿主发出，组件不直连任何地址::

    transport = UpstreamTransport(auth=UpstreamAuth(key_ref, auth_style))
    client = httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(60, connect=10))

- 鉴权：构造时给 `auth`，或按请求放进 `extensions[AUTH_EXTENSION]`（请求级优先，`None` 表示这次不代填）。
  扩展值可以是 `UpstreamAuth`，也可以是含 `key_ref`、`auth_style` 两个字符串字段的映射（组件不 import 本类，
  放的就是普通 dict，对齐稿 §8.1.2）；字段缺了或不是字符串按请求不合规抛 `UpstreamInvalid`。
  Key 所在的头写占位值即可：宿主按 `auth_style` 查表代填，写之前删掉同名头。
- 超时：取 httpx 的 `connect`、`read` 两段交宿主执行（`read` 管等响应头和两块之间的空闲）；
  `write`、`pool` 不适用。没给的用宿主默认值。
- 请求体按块上传；回包首块是状态码和头，之后按块流式交给 httpx（`Content-Encoding` 由 httpx 解）。
  宿主不跟随跳转，3xx 原样回来，由 httpx client 的 `follow_redirects` 决定（跟随时下一跳同样经宿主判定）。
- 失败抛 httpx 的 `TransportError` 子类，另带 `code`、`origin`、`denied`、`retryable`（见 `UpstreamFailure`）。
  出口拒绝是 `UpstreamDenied(httpx.ProxyError)`：`denied=True`、`retryable=False`，组件按 `.denied` 判断，
  不按码前缀判断。
"""

from __future__ import annotations

import math
from collections.abc import AsyncIterable, AsyncIterator, Mapping
from dataclasses import dataclass
from typing import Any, Final, cast

import httpx

from .calls import Call, peer_gone
from .registry import PipeError
from .server import PipeServer, current
from .spec import MS_PER_S, E, F, M, U

# 请求级鉴权放在 `request.extensions` 的这个键下。
AUTH_EXTENSION: Final = "stabledge.upstream_auth"
# httpx 自己的请求级超时扩展及其两段键名。
_TIMEOUT_EXTENSION: Final = "timeout"
_TIMEOUT_KEYS: Final = (("connect", U.CONNECT_TIMEOUT_MS), ("read", U.READ_TIMEOUT_MS))
_CONTENT_LENGTH: Final = "content-length"
_TRANSFER_ENCODING: Final = "transfer-encoding"
_NO_AUTH: Final = object()


@dataclass(frozen=True, slots=True)
class UpstreamAuth:
    key_ref: str
    auth_style: str

    def to_wire(self) -> dict[str, str]:
        return {U.KEY_REF: self.key_ref, U.AUTH_STYLE: self.auth_style}


class UpstreamFailure:
    """出口失败共有的字段，混入到对应的 httpx 异常上。"""

    code: str = ""
    origin: str | None = None
    denied: bool = False
    retryable: bool = False


class UpstreamDenied(UpstreamFailure, httpx.ProxyError):
    """宿主出口拒绝：放行范围、信任表、鉴权不可用。"""

    denied = True


class UpstreamInvalid(UpstreamFailure, httpx.LocalProtocolError):
    """请求本身不合规（URL、方法、头、超时、请求体过大）。"""


class UpstreamConnectError(UpstreamFailure, httpx.ConnectError):
    """没拿到响应头就失败了：DNS、建连、TLS，或宿主管道不在。"""

    retryable = True


class UpstreamReadError(UpstreamFailure, httpx.ReadError):
    """拿到响应头以后读响应体失败。"""

    retryable = True


class UpstreamTimeout(UpstreamFailure, httpx.ReadTimeout):
    retryable = True


class UpstreamInternal(UpstreamFailure, httpx.TransportError):
    """管道或宿主内部错误（不该出现，出现即缺陷）。"""


_DENIED: Final = frozenset(
    {
        E.UPSTREAM_AUTH_UNAVAILABLE,
        E.UPSTREAM_AUTH_SELF_SIGNED,
        E.ORIGIN_NOT_TRUSTED,
        E.UPSTREAM_SCHEME_NOT_ALLOWED,
        E.UPSTREAM_PRIVATE_ADDRESS,
        E.UPSTREAM_PUBLIC_ADDRESS,
        E.UPSTREAM_BLOCKED_ADDRESS,
    }
)
_INVALID: Final = frozenset({E.UPSTREAM_URL_INVALID, E.UPSTREAM_REQUEST_INVALID})
_TRANSPORT: Final = frozenset({E.UPSTREAM_CONNECT_FAILED, E.UPSTREAM_READ_FAILED, E.PEER_GONE})


def _failure_class(code: str, after_head: bool) -> type[UpstreamFailure]:
    if code in _DENIED:
        return UpstreamDenied
    if code in _INVALID:
        return UpstreamInvalid
    if code == E.TIMEOUT:
        return UpstreamTimeout
    if code in _TRANSPORT:
        return UpstreamReadError if after_head else UpstreamConnectError
    return UpstreamInternal


def _failure(err: PipeError, request: httpx.Request, *, after_head: bool) -> Exception:
    cls = _failure_class(err.code, after_head)
    exc = cast(Any, cls)(f"{err.code}: {err.message}", request=request)
    exc.code = err.code
    if isinstance(err.data, dict) and isinstance(err.data.get(F.ORIGIN), str):
        exc.origin = err.data[F.ORIGIN]
    return cast(Exception, exc)


def _internal(message: str, request: httpx.Request) -> Exception:
    return _failure(PipeError(E.INTERNAL, message), request, after_head=False)


def _auth_wire(auth: object, request: httpx.Request) -> dict[str, str]:
    if isinstance(auth, UpstreamAuth):
        return auth.to_wire()
    if isinstance(auth, Mapping):
        key_ref, auth_style = auth.get(U.KEY_REF), auth.get(U.AUTH_STYLE)
        if isinstance(key_ref, str) and isinstance(auth_style, str):
            return UpstreamAuth(key_ref, auth_style).to_wire()
    message = f"{AUTH_EXTENSION} needs string {U.KEY_REF} and {U.AUTH_STYLE}"
    raise _failure(PipeError(E.UPSTREAM_REQUEST_INVALID, message), request, after_head=False)


def _timeouts(request: httpx.Request) -> dict[str, int]:
    timeout = request.extensions.get(_TIMEOUT_EXTENSION) or {}
    out: dict[str, int] = {}
    for key, name in _TIMEOUT_KEYS:
        seconds = timeout.get(key)
        if seconds is not None:
            out[name] = max(1, math.ceil(seconds * MS_PER_S))
    return out


def _body(request: httpx.Request) -> AsyncIterable[bytes] | None:
    headers = request.headers
    length = headers.get(_CONTENT_LENGTH)
    if _TRANSFER_ENCODING in headers or (length is not None and length.strip() != "0"):
        return cast(AsyncIterable[bytes], request.stream)
    return None


def _head(head: Any) -> tuple[int, list[tuple[str, str]]] | None:
    if not isinstance(head, dict):
        return None
    status, headers = head.get(U.STATUS), head.get(U.HEADERS)
    if isinstance(status, bool) or not isinstance(status, int) or not isinstance(headers, list):
        return None
    pairs: list[tuple[str, str]] = []
    for pair in headers:
        if not (isinstance(pair, list) and len(pair) == 2 and all(isinstance(p, str) for p in pair)):
            return None
        pairs.append((pair[0], pair[1]))
    return status, pairs


class _ResponseStream(httpx.AsyncByteStream):
    def __init__(self, call: Call, request: httpx.Request) -> None:
        self._call = call
        self._request = request

    async def __aiter__(self) -> AsyncIterator[bytes]:
        try:
            async for item in self._call:
                if not isinstance(item, bytes):
                    raise _internal("json chunk inside an upstream body", self._request)
                yield item
        except PipeError as exc:
            raise _failure(exc, self._request, after_head=True) from exc

    async def aclose(self) -> None:
        await self._call.aclose()


class UpstreamTransport(httpx.AsyncBaseTransport):
    def __init__(self, *, auth: UpstreamAuth | None = None, server: PipeServer | None = None) -> None:
        self._auth = auth
        # 默认取当前管道会话；单测可指定。
        self._server = server

    def _params(self, request: httpx.Request) -> dict[str, Any]:
        params: dict[str, Any] = {
            U.METHOD: request.method,
            U.URL: str(request.url),
            U.HEADERS: [[name, value] for name, value in request.headers.multi_items()],
            **_timeouts(request),
        }
        auth = request.extensions.get(AUTH_EXTENSION, _NO_AUTH)
        if auth is _NO_AUTH:
            auth = self._auth
        if auth is not None:
            params[U.AUTH] = _auth_wire(auth, request)
        return params

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        server = self._server or current()
        if server is None:
            raise _failure(peer_gone(), request, after_head=False)
        call = server.call(M.NET_UPSTREAM, self._params(request), blob=_body(request))
        try:
            await call.start()
            head = _head(await anext(call))
        except PipeError as exc:
            await call.aclose()
            raise _failure(exc, request, after_head=False) from exc
        except StopAsyncIteration:
            await call.aclose()
            raise _internal("net.upstream ended without a response head", request) from None
        except BaseException:
            await call.aclose()
            raise
        if head is None:
            await call.aclose()
            raise _internal("malformed net.upstream response head", request)
        status, headers = head
        return httpx.Response(status, headers=headers, stream=_ResponseStream(call, request), request=request)
