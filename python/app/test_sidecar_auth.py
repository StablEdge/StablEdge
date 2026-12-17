"""入站鉴权只认宿主私有管道：非管道请求 401、文档路由关闭、SSE 不被缓冲、令牌不外泄给子进程。"""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator

import pytest
from fastapi import FastAPI, WebSocket
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.websockets import WebSocketDisconnect

from app.api.auth_middleware import (
    UNAUTHORIZED_CODE,
    UNAUTHORIZED_MESSAGE,
    SidecarAuthMiddleware,
    install_http_middleware,
)
from app.api.transport import as_pipe_request, pipe_scope

SSE_PATH = "/sse"
WS_PATH = "/ws"
SSE_MEDIA_TYPE = "text/event-stream"
SSE_FRAMES = ("data: one\n\n", "data: two\n\n", "data: three\n\n")
HIGH_RISK_ROUTES = (
    ("POST", "/api/v1/code/run"),
    ("POST", "/api/v1/agent/stream"),
    ("POST", "/api/v1/agent/tool-approval"),
    ("POST", "/api/v1/settings/scope"),
)
DOC_ROUTES = ("/docs", "/redoc", "/openapi.json")
#: 退役的旧令牌头：带上它也不再放行。
RETIRED_TOKEN_HEADER = "x-stabledge-sidecar-token"
SECRET_ENV_NAMES = {"AGENT_SIDECAR_SHUTDOWN_TOKEN", "AGENT_PLUGIN_BROKER_TOKEN"}
EXPECTED_401_BODY = {
    "success": False,
    "error": UNAUTHORIZED_MESSAGE,
    "code": UNAUTHORIZED_CODE,
    "retryable": False,
}


@pytest.fixture
def direct_client() -> TestClient:
    from app.main import app

    return TestClient(app)


@pytest.fixture
def pipe_client() -> TestClient:
    from app.main import app

    return TestClient(as_pipe_request(app, internal=True))


def _mini_app() -> FastAPI:
    """与 sidecar 同一套中间件装配的最小应用：一个 SSE 路由 + 一个 WebSocket 路由。"""
    app = FastAPI()
    install_http_middleware(app)

    async def frames() -> AsyncIterator[str]:
        for frame in SSE_FRAMES:
            yield frame

    @app.get(SSE_PATH)
    async def sse() -> StreamingResponse:
        return StreamingResponse(frames(), media_type=SSE_MEDIA_TYPE)

    @app.websocket(WS_PATH)
    async def ws(websocket: WebSocket) -> None:
        await websocket.accept()
        await websocket.close()

    return app


def test_request_not_from_the_pipe_is_401_with_envelope(direct_client: TestClient) -> None:
    resp = direct_client.get("/health")
    assert resp.status_code == 401
    assert resp.json() == EXPECTED_401_BODY


def test_retired_token_header_no_longer_lets_anything_in(direct_client: TestClient) -> None:
    resp = direct_client.get("/health", headers={RETIRED_TOKEN_HEADER: "any"})
    assert resp.status_code == 401


def test_pipe_request_reaches_routes(pipe_client: TestClient) -> None:
    resp = pipe_client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


@pytest.mark.parametrize(("method", "path"), HIGH_RISK_ROUTES)
def test_high_risk_routes_are_rejected_before_routing(direct_client: TestClient, method: str, path: str) -> None:
    resp = direct_client.request(method, path, json={})
    assert resp.status_code == 401
    assert resp.json() == EXPECTED_401_BODY


def test_cors_is_gone_preflight_gets_401(direct_client: TestClient) -> None:
    resp = direct_client.options(
        "/api/v1/settings/general",
        headers={"Origin": "http://localhost:1420", "Access-Control-Request-Method": "PUT"},
    )
    assert resp.status_code == 401
    assert "access-control-allow-origin" not in resp.headers


@pytest.mark.parametrize("path", DOC_ROUTES)
def test_docs_and_openapi_routes_are_gone(pipe_client: TestClient, path: str) -> None:
    assert pipe_client.get(path).status_code == 404


def test_codegen_can_still_build_the_spec() -> None:
    from app.main import app

    assert "/health" in app.openapi()["paths"]


def test_scrub_removes_host_internal_tokens_but_keeps_config(monkeypatch: pytest.MonkeyPatch) -> None:
    """11-23 加固 D：关机令牌、插件 broker 令牌读进 config 后从环境删掉；名字与宿主注入的一致。"""
    from app.config import AppConfig, scrub_secret_env, secret_token_env_names

    # 与宿主 src-tauri/src/sidecar/command.rs 注入的变量名对齐。
    assert set(secret_token_env_names()) == SECRET_ENV_NAMES
    monkeypatch.setenv("AGENT_SIDECAR_SHUTDOWN_TOKEN", "shutdown-secret")
    monkeypatch.setenv("AGENT_PLUGIN_BROKER_TOKEN", "broker-secret")
    monkeypatch.setenv("AGENT_HOST", "127.0.0.1")
    loaded = AppConfig()
    scrub_secret_env()
    assert not SECRET_ENV_NAMES & set(os.environ)
    assert os.environ["AGENT_HOST"] == "127.0.0.1"  # 只删令牌，不动别的配置
    assert (loaded.sidecar_shutdown_token, loaded.plugin_broker_token) == ("shutdown-secret", "broker-secret")


def test_child_process_started_after_scrub_inherits_no_token(monkeypatch: pytest.MonkeyPatch) -> None:
    import subprocess
    import sys

    from app.config import scrub_secret_env

    for name in SECRET_ENV_NAMES:
        monkeypatch.setenv(name, "secret")
    scrub_secret_env()
    probe = "import os; print(sorted(k for k in os.environ if k.endswith('_TOKEN')))"
    out = subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, check=True).stdout
    assert "SHUTDOWN" not in out and "BROKER" not in out


def test_sse_streams_over_the_pipe_only() -> None:
    app = _mini_app()
    with TestClient(as_pipe_request(app, internal=False)).stream("GET", SSE_PATH) as resp:
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith(SSE_MEDIA_TYPE)
        assert "".join(resp.iter_text()) == "".join(SSE_FRAMES)
    assert TestClient(app).get(SSE_PATH).status_code == 401


def test_middleware_is_pure_asgi_and_forwards_each_sse_chunk() -> None:
    """直接走 ASGI：每一帧都作为单独的 body 消息透传，中间件不攒包。"""
    assert not issubclass(SidecarAuthMiddleware, BaseHTTPMiddleware)
    app = _mini_app()
    sent: list[dict] = []
    first = True
    never = asyncio.Event()

    async def receive() -> dict:
        nonlocal first
        if first:
            first = False
            return {"type": "http.request", "body": b"", "more_body": False}
        await never.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": SSE_PATH,
        "raw_path": SSE_PATH.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [],
        "client": ("127.0.0.1", 1),
        "server": ("127.0.0.1", 2),
        **pipe_scope(internal=False),
    }
    asyncio.run(app(scope, receive, send))
    bodies = [m["body"] for m in sent if m["type"] == "http.response.body" and m.get("body")]
    assert bodies == [frame.encode() for frame in SSE_FRAMES]


def test_websocket_handshake_is_always_refused() -> None:
    client = TestClient(_mini_app())
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(WS_PATH):
            pass
