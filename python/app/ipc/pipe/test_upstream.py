from __future__ import annotations

import asyncio
from typing import Any

import httpx
import pytest

from .frames import Binary
from .registry import Registry
from .spec import SIDECAR_PARITY, E, F, K, M, U
from .testing import FakeHost
from .upstream import AUTH_EXTENSION, UpstreamAuth, UpstreamTransport

pytestmark = pytest.mark.asyncio

CALL_ID = SIDECAR_PARITY
URL = "https://api.example.test/v1/chat?x=1"
AUTH = UpstreamAuth("key-1", "header-bearer")
CONNECT_S, READ_S = 2, 3.5
ORIGIN = "https://api.example.test"


async def _started() -> FakeHost:
    host = FakeHost()
    await host.started(Registry())
    return host


async def _intake(host: FakeHost) -> tuple[dict[str, Any], bytes | None]:
    """收一个 `net.upstream` 请求和它的请求体。"""
    req = await host.recv()
    assert isinstance(req, dict) and req[F.KIND] == K.REQ and req[F.METHOD] == M.NET_UPSTREAM, req
    if not req.get(F.BLOB):
        return req[F.PARAMS], None
    body = b""
    while True:
        frame = await host.recv()
        if isinstance(frame, Binary):
            body += frame.data
            continue
        assert frame == {F.KIND: K.END, F.ID: CALL_ID, F.SEQ: frame[F.SEQ]}
        return req[F.PARAMS], body


def _head(status: int, headers: list[list[str]]) -> dict[str, Any]:
    return {F.KIND: K.CHUNK, F.ID: CALL_ID, F.SEQ: 0, F.DATA: {U.STATUS: status, U.HEADERS: headers}}


def _err(code: str, origin: str | None = None) -> dict[str, Any]:
    err: dict[str, Any] = {F.CODE: code, F.MESSAGE: "m"}
    if origin is not None:
        err[F.DETAIL] = {F.ORIGIN: origin}
    return {F.KIND: K.RES, F.ID: CALL_ID, F.ERR: err}


def _client(host: FakeHost) -> httpx.AsyncClient:
    transport = UpstreamTransport(auth=AUTH, server=host.server)
    return httpx.AsyncClient(transport=transport, timeout=httpx.Timeout(READ_S, connect=CONNECT_S))


async def test_get_streams_status_headers_and_body() -> None:
    host = await _started()
    async with _client(host) as client:
        task = asyncio.create_task(client.get(URL, headers={"x-api-key": "placeholder"}))
        params, body = await _intake(host)
        assert body is None
        assert (params[U.METHOD], params[U.URL]) == ("GET", URL)
        assert ["x-api-key", "placeholder"] in params[U.HEADERS]
        assert params[U.AUTH] == {U.KEY_REF: AUTH.key_ref, U.AUTH_STYLE: AUTH.auth_style}
        assert (params[U.CONNECT_TIMEOUT_MS], params[U.READ_TIMEOUT_MS]) == (2000, 3500)
        host.send(_head(201, [["content-type", "text/plain"], ["x-a", "1"], ["x-a", "2"]]))
        host.send_binary(CALL_ID, 1, b"hel")
        host.send_binary(CALL_ID, 2, b"lo")
        host.send({F.KIND: K.END, F.ID: CALL_ID, F.SEQ: 3})
        response = await task
    assert response.status_code == 201
    assert response.text == "hello"
    assert response.headers.get_list("x-a") == ["1", "2"]
    host.close()
    await host.stopped()


async def test_post_uploads_the_body_and_auth_can_be_dropped_per_request() -> None:
    host = await _started()
    async with _client(host) as client:
        task = asyncio.create_task(client.post(URL, content=b"payload", extensions={AUTH_EXTENSION: None}))
        params, body = await _intake(host)
        assert body == b"payload"
        assert U.AUTH not in params
        host.send(_head(200, []))
        host.send({F.KIND: K.END, F.ID: CALL_ID, F.SEQ: 1})
        assert (await task).content == b""
    host.close()
    await host.stopped()


async def test_auth_extension_may_be_a_plain_mapping() -> None:
    """组件（MH wheel）放的是普通 dict，不是 `UpstreamAuth`（对齐稿 §8.1.2）。"""
    host = await _started()
    plain = {U.KEY_REF: "key-2", U.AUTH_STYLE: "header-x-api-key"}
    async with _client(host) as client:
        task = asyncio.create_task(client.get(URL, extensions={AUTH_EXTENSION: plain}))
        params, _ = await _intake(host)
        assert params[U.AUTH] == plain
        host.send(_head(200, []))
        host.send({F.KIND: K.END, F.ID: CALL_ID, F.SEQ: 1})
        assert (await task).status_code == 200
    host.close()
    await host.stopped()


@pytest.mark.parametrize(
    "bad",
    [{U.KEY_REF: "key-2"}, {U.KEY_REF: "key-2", U.AUTH_STYLE: 7}, "key-2"],
)
async def test_malformed_auth_extension_is_an_invalid_request(bad: object) -> None:
    host = await _started()
    async with _client(host) as client:
        with pytest.raises(httpx.LocalProtocolError) as caught:
            await client.get(URL, extensions={AUTH_EXTENSION: bad})
    exc: Any = caught.value
    assert (exc.code, exc.denied, exc.retryable) == (E.UPSTREAM_REQUEST_INVALID, False, False)
    host.close()
    await host.stopped()


@pytest.mark.parametrize(
    ("code", "error", "denied", "retryable"),
    [
        (E.UPSTREAM_PRIVATE_ADDRESS, httpx.ProxyError, True, False),
        (E.ORIGIN_NOT_TRUSTED, httpx.ProxyError, True, False),
        (E.UPSTREAM_URL_INVALID, httpx.LocalProtocolError, False, False),
        (E.UPSTREAM_CONNECT_FAILED, httpx.ConnectError, False, True),
        (E.TIMEOUT, httpx.ReadTimeout, False, True),
        (E.INTERNAL, httpx.TransportError, False, False),
    ],
)
async def test_errors_before_the_head_map_to_httpx(
    code: str, error: type[Exception], denied: bool, retryable: bool
) -> None:
    host = await _started()
    async with _client(host) as client:
        task = asyncio.create_task(client.get(URL))
        await _intake(host)
        host.send(_err(code, ORIGIN))
        with pytest.raises(error) as caught:
            await task
    exc: Any = caught.value
    assert (exc.code, exc.origin, exc.denied, exc.retryable) == (code, ORIGIN, denied, retryable)
    host.close()
    await host.stopped()


async def test_failures_after_the_head_are_read_errors() -> None:
    host = await _started()
    async with _client(host) as client:
        opened = asyncio.create_task(client.send(client.build_request("GET", URL), stream=True))
        await _intake(host)
        host.send(_head(200, []))
        response = await opened
        host.send_binary(CALL_ID, 1, b"partial")
        host.send(_err(E.UPSTREAM_READ_FAILED))
        with pytest.raises(httpx.ReadError) as caught:
            await response.aread()
        await response.aclose()
    assert getattr(caught.value, "retryable", None) is True
    host.close()
    await host.stopped()


async def test_closing_the_response_early_cancels_the_call() -> None:
    host = await _started()
    async with _client(host) as client:
        opened = asyncio.create_task(client.send(client.build_request("GET", URL), stream=True))
        await _intake(host)
        host.send(_head(200, []))
        response = await opened
        await response.aclose()
    assert await host.recv() == {F.KIND: K.CANCEL, F.ID: CALL_ID}
    host.close()
    await host.stopped()


async def test_without_a_pipe_session_requests_fail_to_connect() -> None:
    async with httpx.AsyncClient(transport=UpstreamTransport()) as client:
        with pytest.raises(httpx.ConnectError) as caught:
            await client.get(URL)
    assert getattr(caught.value, "code", None) == E.PEER_GONE
