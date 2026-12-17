"""首帧前降级收敛（10-29 联调）：拿到明确 HTTP / 结构化错误时上游只被调用 1 次。

走真实 `BackendProxyChatModel._astream` → `run_stream_async`，用 `httpx.MockTransport`
模拟 DAB，并按路径记下流式 / 非流式两类请求。只有流式通道本身的故障（流协议解析失败、
首帧前连接中断）才允许补发一次非流式。
"""

from __future__ import annotations

import asyncio
import json
import unittest
from collections.abc import Callable
from unittest.mock import patch

import httpx

from app.credentials.testing import installed_lease
from app.llm.proxy import stream as stream_mod
from app.llm.proxy.errors import BackendProxyHttpError
from app.llm.proxy.model import BackendProxyChatModel
from app.llm.proxy.stream_fallback import allows_non_stream_fallback
from app.llm.proxy.tool_schema import InvalidToolSchemaError
from app.primitives.messages import HumanMessage

_MSGS = [HumanMessage(content="hi")]
_STREAM_SUFFIX = "/llm/chat/stream"
_GENERATE_SUFFIX = "/llm/chat"
_FALLBACK_BODY = {"content": "fallback-body"}

Handler = Callable[[httpx.Request], httpx.Response]


def _error(status: int, code: str, *, retryable: bool | None = None) -> Handler:
    envelope: dict = {"error": {"code": code, "message": f"{code} injected"}}
    if retryable is not None:
        envelope["error"]["retryable"] = retryable
    return lambda _req: httpx.Response(status, json=envelope)


def _sse(*events: dict) -> Handler:
    body = "\n".join(f"data: {json.dumps(evt)}" for evt in events).encode("utf-8")
    return lambda _req: httpx.Response(200, content=body)


def _disconnect(_req: httpx.Request) -> httpx.Response:
    raise httpx.RemoteProtocolError("peer closed connection without sending complete message body")


class _Dab:
    """按路径区分流式 / 非流式；非流式一律成功，用来观察是否发生了降级。"""

    def __init__(self, stream_handler: Handler) -> None:
        self.stream_handler = stream_handler
        self.paths: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.paths.append(path)
        if path.endswith(_STREAM_SUFFIX):
            return self.stream_handler(request)
        return httpx.Response(200, json=_FALLBACK_BODY)

    @property
    def stream_calls(self) -> int:
        return sum(path.endswith(_STREAM_SUFFIX) for path in self.paths)

    @property
    def generate_calls(self) -> int:
        return sum(path.endswith(_GENERATE_SUFFIX) for path in self.paths)


class FirstFrameFallbackTests(unittest.TestCase):
    def setUp(self) -> None:
        self.model = BackendProxyChatModel(model_key="test-model")
        lease = installed_lease(agent_backend_url="http://dab.test")
        lease.__enter__()
        self.addCleanup(lease.__exit__, None, None, None)

    def _run(self, dab: _Dab) -> list[str]:
        real_client = httpx.AsyncClient
        transport = httpx.MockTransport(dab)

        def make(**kwargs):
            kwargs["transport"] = transport
            return real_client(**kwargs)

        async def collect() -> list[str]:
            return [str(chunk.message.content) async for chunk in self.model._astream(_MSGS)]

        with patch.object(stream_mod.httpx, "AsyncClient", side_effect=make):
            return asyncio.run(collect())

    def test_explicit_http_errors_reach_upstream_once(self) -> None:
        cases = {
            "401 provider auth": _error(401, "PROVIDER_AUTH_FAILED", retryable=False),
            "401 bare": lambda _req: httpx.Response(401, content=b"unauthorized"),
            "400 validation": _error(400, "VALIDATION_ERROR", retryable=False),
            "400 context overflow": _error(400, "CONTEXT_TIER_LIMIT_EXCEEDED", retryable=False),
            "429 rate limited": _error(429, "PROVIDER_RATE_LIMITED", retryable=True),
            "502 overloaded": _error(502, "PROVIDER_OVERLOADED", retryable=True),
            "503 no envelope": lambda _req: httpx.Response(503, content=b"<html>busy</html>"),
        }
        for name, handler in cases.items():
            with self.subTest(case=name):
                dab = _Dab(handler)
                with self.assertRaises(BackendProxyHttpError):
                    self._run(dab)
                self.assertEqual((dab.stream_calls, dab.generate_calls), (1, 0))

    def test_structured_error_frame_before_first_chunk_is_not_downgraded(self) -> None:
        frames = {
            "rate limited": {"type": "error", "code": "PROVIDER_RATE_LIMITED", "retryable": True, "status": 429},
            "read timeout": {"type": "error", "code": "PROVIDER_READ_TIMEOUT", "retryable": True},
            "validation": {"type": "error", "code": "VALIDATION_ERROR", "status": 400},
        }
        for name, frame in frames.items():
            with self.subTest(frame=name):
                dab = _Dab(_sse(frame))
                with self.assertRaises(BackendProxyHttpError):
                    self._run(dab)
                self.assertEqual((dab.stream_calls, dab.generate_calls), (1, 0))

    def test_lossy_gateway_frame_falls_back_once_to_recover_real_code(self) -> None:
        """DAB 3ccbe93 把上游 429 抹成无状态的 MODEL_HUB_UNAVAILABLE，只能靠非流式拿回真实码。"""
        frame = {
            "type": "error",
            "error": "MODEL_HUB_UNAVAILABLE: model-hub stream failure: StreamError",
            "code": "MODEL_HUB_UNAVAILABLE",
            "message": "model-hub stream failure: StreamError",
            "retryable": True,
            "upstream_service": "model-hub",
        }
        dab = _Dab(_sse(frame))
        self.assertEqual(self._run(dab), ["fallback-body"])
        self.assertEqual((dab.stream_calls, dab.generate_calls), (1, 1))

    def test_gateway_unavailable_with_upstream_status_is_not_downgraded(self) -> None:
        frame = {"type": "error", "code": "MODEL_HUB_UNAVAILABLE", "retryable": True, "upstream_http_status": 503}
        dab = _Dab(_sse(frame))
        with self.assertRaises(BackendProxyHttpError):
            self._run(dab)
        self.assertEqual((dab.stream_calls, dab.generate_calls), (1, 0))

    def test_stream_protocol_failures_still_fall_back_once(self) -> None:
        cases = {
            "disconnect before first frame": _disconnect,
            "stream ended without done": _sse({"type": "ping"}),
        }
        for name, handler in cases.items():
            with self.subTest(case=name):
                dab = _Dab(handler)
                self.assertEqual(self._run(dab), ["fallback-body"])
                self.assertEqual((dab.stream_calls, dab.generate_calls), (1, 1))


class AllowsNonStreamFallbackTests(unittest.TestCase):
    def test_channel_failures_allow_fallback(self) -> None:
        for exc in (
            httpx.RemoteProtocolError("peer closed"),
            httpx.ReadTimeout("read timed out"),
            json.JSONDecodeError("bad frame", "x", 0),
            RuntimeError("upstream_disconnect: stream ended without a terminating 'done' event"),
        ):
            with self.subTest(exc=repr(exc)):
                self.assertTrue(allows_non_stream_fallback(exc))

    def test_explicit_errors_never_fall_back(self) -> None:
        wrapped = RuntimeError("wrapper")
        wrapped.__cause__ = BackendProxyHttpError.__new__(BackendProxyHttpError)
        for exc in (
            RuntimeError("Backend LLM HTTP 429: rate limited"),
            RuntimeError("Backend LLM HTTP 0: PROVIDER_AUTH_FAILED"),
            InvalidToolSchemaError("bad schema"),
            wrapped,
        ):
            with self.subTest(exc=repr(exc)):
                self.assertFalse(allows_non_stream_fallback(exc))


if __name__ == "__main__":
    unittest.main()
