from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from typing import Any

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import StreamingResponse

from .asgi import PIPE_SCOPE_EXTENSION, register_asgi
from .frames import Binary
from .lifespan import AsgiLifespan, LifespanError
from .registry import Registry
from .spec import E, F, H, K, M
from .testing import FakeHost, eventually

pytestmark = pytest.mark.asyncio

SSE_PARTS = 3
CONTENT_TYPE = "content-type"


def _app(seen: dict[str, Any]) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        seen["lifespan"] = "up"
        yield {"tag": "from-lifespan"}
        seen["lifespan"] = "down"

    app = FastAPI(lifespan=lifespan)

    @app.get("/api/v1/info")
    async def info(request: Request, q: str = "") -> dict[str, Any]:
        return {
            "q": q,
            "token": request.headers.get("x-token"),
            "piped": PIPE_SCOPE_EXTENSION in request.scope["extensions"],
            "client": request.client,
            "tag": request.state.tag,
        }

    @app.post("/api/v1/echo")
    async def echo(request: Request) -> dict[str, Any]:
        return {"body": await request.json()}

    @app.get("/api/v1/sse")
    async def sse() -> StreamingResponse:
        async def parts():
            for i in range(SSE_PARTS):
                yield f"data: {i}\n\n"

        return StreamingResponse(parts(), media_type="text/event-stream")

    @app.get("/api/v1/hang")
    async def hang() -> StreamingResponse:
        async def parts():
            yield "data: first\n\n"
            try:
                await asyncio.sleep(3600)
            except asyncio.CancelledError:
                seen["hang_cancelled"] = True
                raise
            yield "data: never\n\n"

        return StreamingResponse(parts(), media_type="text/event-stream")

    return app


async def _served(app: Any) -> tuple[FakeHost, AsgiLifespan]:
    lifespan = AsgiLifespan(app)
    await lifespan.startup()
    registry = Registry()
    register_asgi(registry, app, lifespan.state)
    host = FakeHost()
    await host.started(registry)
    return host, lifespan


def _params(method: str, path: str, query: str = "", headers: list[list[str]] | None = None) -> dict[str, Any]:
    return {H.METHOD: method, H.PATH: path, H.QUERY: query, H.HEADERS: headers or []}


async def _response(host: FakeHost) -> tuple[dict[str, Any], list[bytes]]:
    """收一个 `http` 回包：首块、各二进制块，直到 `end`。"""
    head = await host.recv()
    assert isinstance(head, dict) and head[F.KIND] == K.CHUNK, head
    parts: list[bytes] = []
    while True:
        frame = await host.recv()
        if isinstance(frame, Binary):
            parts.append(frame.data)
            continue
        assert frame[F.KIND] == K.END, frame
        return head[F.DATA], parts


def _header(head: dict[str, Any], name: str) -> str | None:
    return next((v for k, v in head[H.HEADERS] if k == name), None)


async def test_json_route_with_query_headers_and_lifespan_state() -> None:
    seen: dict[str, Any] = {}
    host, lifespan = await _served(_app(seen))
    assert seen["lifespan"] == "up"
    host.req(0, M.HTTP, _params("get", "/api/v1/info", "q=%E4%BD%A0", [["X-Token", "t1"]]))
    head, parts = await _response(host)
    assert head[H.STATUS] == 200
    assert _header(head, CONTENT_TYPE) == "application/json"
    body = json.loads(b"".join(parts))
    assert body == {"q": "你", "token": "t1", "piped": True, "client": None, "tag": "from-lifespan"}
    host.close()
    await host.stopped()
    await lifespan.shutdown()
    assert seen["lifespan"] == "down"


async def test_post_body_arrives_as_blob() -> None:
    host, _ = await _served(_app({}))
    host.req(0, M.HTTP, _params("POST", "/api/v1/echo", headers=[[CONTENT_TYPE, "application/json"]]), blob=True)
    payload = json.dumps({"a": "b" * 10}).encode()
    host.send_binary(0, 0, payload[:5])
    host.send_binary(0, 1, payload[5:])
    host.send({F.KIND: K.END, F.ID: 0, F.SEQ: 2})
    head, parts = await _response(host)
    assert head[H.STATUS] == 200
    assert json.loads(b"".join(parts)) == {"body": {"a": "b" * 10}}
    host.close()
    await host.stopped()


async def test_sse_parts_and_unknown_route() -> None:
    host, _ = await _served(_app({}))
    host.req(0, M.HTTP, _params("GET", "/api/v1/sse"))
    head, parts = await _response(host)
    assert head[H.STATUS] == 200 and _header(head, CONTENT_TYPE).startswith("text/event-stream")
    assert b"".join(parts) == b"".join(f"data: {i}\n\n".encode() for i in range(SSE_PARTS))
    host.req(2, M.HTTP, _params("GET", "/api/v1/missing"))
    head, _ = await _response(host)
    assert head[H.STATUS] == 404
    host.close()
    await host.stopped()


async def test_cancel_reaches_the_app() -> None:
    seen: dict[str, Any] = {}
    host, _ = await _served(_app(seen))
    host.req(0, M.HTTP, _params("GET", "/api/v1/hang"))
    assert (await host.recv())[F.DATA][H.STATUS] == 200
    assert (await host.recv()).data == b"data: first\n\n"
    host.send({F.KIND: K.CANCEL, F.ID: 0})
    assert (await host.recv())[F.ERR][F.CODE] == E.CANCELLED
    await eventually(lambda: seen.get("hang_cancelled", False))
    host.close()
    await host.stopped()


async def test_bad_params_and_failure_before_headers() -> None:
    async def broken(scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "lifespan":
            message = await receive()
            await send({"type": message["type"] + ".complete"})
            await receive()
            return
        raise RuntimeError("secret detail")

    host, _ = await _served(broken)
    host.req(0, M.HTTP, {H.METHOD: "GET", H.PATH: "no-slash"})
    assert (await host.recv())[F.ERR][F.CODE] == E.PROTOCOL_ERROR
    host.req(2, M.HTTP, _params("GET", "/x"))
    err = (await host.recv())[F.ERR]
    assert err[F.CODE] == E.INTERNAL and "secret" not in err[F.MESSAGE]
    host.close()
    await host.stopped()


async def test_lifespan_failure_is_reported() -> None:
    async def refuses(scope: Any, receive: Any, send: Any) -> None:
        await receive()
        await send({"type": "lifespan.startup.failed", "message": "db locked"})

    with pytest.raises(LifespanError, match="db locked"):
        await AsgiLifespan(refuses).startup()
