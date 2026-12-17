"""请求从哪条传输进来：鉴权只认宿主私有管道（对齐稿 v0.1 §2.2 第 7 条）。

sidecar 不再监听端口，请求只会经管道 `http` 方法进来，scope 里带 `PIPE_SCOPE_EXTENSION` 标记
（HTTP 客户端伪造不了）。标记里 `internal` 为真表示宿主自己发的；替前端代发的不带。

- 普通接口（原 G、L 级）：经管道来的都放行（中间件 `auth_middleware`）。
- 仅宿主内部可调的接口（原 S、I 级：shutdown、cancel、steer、workers、managed skills、安装校验等）：
  调 [`require_host_internal`]，默认拒。宿主代理另外按路径显式拦一道。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Final

from fastapi import HTTPException, Request

from app.ipc.pipe.asgi import PIPE_SCOPE_EXTENSION, AsgiApp
from app.ipc.pipe.spec import H

FORBIDDEN_STATUS: Final = 403
HOST_INTERNAL_ONLY_DETAIL: Final = "restricted to host-internal calls"


def pipe_marker(scope: Mapping[str, Any]) -> Mapping[str, Any] | None:
    marker = (scope.get("extensions") or {}).get(PIPE_SCOPE_EXTENSION)
    return marker if isinstance(marker, Mapping) else None


def is_pipe_request(scope: Mapping[str, Any]) -> bool:
    return pipe_marker(scope) is not None


def is_trusted_transport(request: Request) -> bool:
    """宿主经管道自己发的请求（不是替前端代发的）。"""
    marker = pipe_marker(request.scope)
    return marker is not None and marker.get(H.INTERNAL) is True


def require_host_internal(request: Request) -> None:
    if not is_trusted_transport(request):
        raise HTTPException(status_code=FORBIDDEN_STATUS, detail=HOST_INTERNAL_ONLY_DETAIL)


def pipe_scope(*, internal: bool) -> dict[str, Any]:
    """测试用：经管道进来的请求 scope 里和鉴权有关的部分。"""
    return {"extensions": {PIPE_SCOPE_EXTENSION: {H.INTERNAL: internal}}}


def as_pipe_request(app: AsgiApp, *, internal: bool) -> AsgiApp:
    """测试用：把每个 HTTP 请求包装成经管道进来的（`TestClient(as_pipe_request(app, internal=True))`）。"""

    async def wrapped(scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "http":
            extensions = {**(scope.get("extensions") or {}), **pipe_scope(internal=internal)["extensions"]}
            scope = {**scope, "extensions": extensions}
        await app(scope, receive, send)

    return wrapped


__all__ = [
    "as_pipe_request",
    "is_pipe_request",
    "is_trusted_transport",
    "pipe_marker",
    "pipe_scope",
    "require_host_internal",
]
