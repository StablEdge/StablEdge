"""sidecar 入站鉴权中间件：只认宿主私有管道。

sidecar 不再监听任何端口（0.4.7 管道第四笔），请求只会经管道 `http` 方法进来，scope 里带
管道标记（见 ``app.api.transport``），握手即鉴权。原来的宿主全局令牌头和 CORS 都随之退役。

中间件是**纯 ASGI**（不是 ``BaseHTTPMiddleware``）：放行的请求原样把 ``receive`` / ``send``
交给下游，不缓冲响应体，SSE（``/api/v1/agent/stream``）照常逐帧流出。

- 经管道进来的 HTTP 请求放行；仅宿主内部可调的接口另由 ``require_host_internal`` 把关。
- 其余 HTTP 请求（含 ``/health``）回 401（统一失败信封，``code=SIDECAR_UNAUTHORIZED``），
  WebSocket 握手一律拒绝。只有进程内测试客户端会走到这里。
- ``lifespan`` 等非请求 scope 不涉及鉴权，直接下传。
"""

from __future__ import annotations

from typing import Final

from fastapi import FastAPI
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.api._envelope import err
from app.api.transport import is_pipe_request

#: 不是经宿主管道进来的请求（HTTP 401）。登记见 ``docs/error-codes.md`` §3。
UNAUTHORIZED_CODE: Final = "SIDECAR_UNAUTHORIZED"
UNAUTHORIZED_MESSAGE: Final = "sidecar only accepts requests over the host pipe"
_SCOPE_HTTP: Final = "http"
_SCOPE_WEBSOCKET: Final = "websocket"
_HTTP_UNAUTHORIZED: Final = 401
#: WebSocket 关闭码 1008：违反策略（握手阶段关闭即 HTTP 403）。
_WS_POLICY_VIOLATION: Final = 1008


def unauthorized_response() -> JSONResponse:
    body = err(UNAUTHORIZED_MESSAGE, code=UNAUTHORIZED_CODE, retryable=False)
    return JSONResponse(status_code=_HTTP_UNAUTHORIZED, content=body.model_dump())


class SidecarAuthMiddleware:
    """不是经管道进来的请求在最外层拦下，不会进到任何路由。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        kind = scope["type"]
        if kind not in (_SCOPE_HTTP, _SCOPE_WEBSOCKET) or (kind == _SCOPE_HTTP and is_pipe_request(scope)):
            await self.app(scope, receive, send)
            return
        if kind == _SCOPE_WEBSOCKET:
            await send({"type": "websocket.close", "code": _WS_POLICY_VIOLATION})
            return
        await unauthorized_response()(scope, receive, send)


def install_http_middleware(app: FastAPI) -> None:
    app.add_middleware(SidecarAuthMiddleware)
