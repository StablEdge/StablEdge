"""鉴权只认宿主私有管道：普通接口经管道即放行，仅宿主内部可调的接口还要 `internal`。"""

from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.api.auth_middleware import install_http_middleware
from app.api.transport import (
    FORBIDDEN_STATUS,
    HOST_INTERNAL_ONLY_DETAIL,
    as_pipe_request,
    is_pipe_request,
    pipe_scope,
    require_host_internal,
)

OPEN_PATH = "/open"
HOST_ONLY_PATH = "/host-only"
OK_STATUS = 200
UNAUTHORIZED_STATUS = 401


def _app() -> FastAPI:
    app = FastAPI()
    install_http_middleware(app)

    @app.get(OPEN_PATH)
    async def open_route() -> dict[str, bool]:
        return {"ok": True}

    @app.get(HOST_ONLY_PATH)
    async def host_only(request: Request) -> dict[str, bool]:
        require_host_internal(request)
        return {"ok": True}

    return app


def test_pipe_marker_detection() -> None:
    assert is_pipe_request(pipe_scope(internal=False))
    assert is_pipe_request(pipe_scope(internal=True))
    assert not is_pipe_request({})
    assert not is_pipe_request({"extensions": None})


def test_host_internal_call_passes_everything() -> None:
    client = TestClient(as_pipe_request(_app(), internal=True))
    assert client.get(OPEN_PATH).status_code == OK_STATUS
    assert client.get(HOST_ONLY_PATH).status_code == OK_STATUS


def test_frontend_proxied_call_is_refused_on_host_only_routes() -> None:
    client = TestClient(as_pipe_request(_app(), internal=False))
    assert client.get(OPEN_PATH).status_code == OK_STATUS
    refused = client.get(HOST_ONLY_PATH)
    assert refused.status_code == FORBIDDEN_STATUS
    assert refused.json()["detail"] == HOST_INTERNAL_ONLY_DETAIL


def test_request_not_from_the_pipe_is_refused() -> None:
    # sidecar 只认管道：不经管道进来的请求一律 401。
    client = TestClient(_app())
    assert client.get(OPEN_PATH).status_code == UNAUTHORIZED_STATUS
    assert client.get(HOST_ONLY_PATH).status_code == UNAUTHORIZED_STATUS
