"""5a 网关限流验证：网关回 429 信封 → proxy 解析 → ``ainvoke_with_retry`` 退避重发 → 恢复。

子代理与主对话走同一个 ``build_agent_graph`` → ``agent_node`` → ``ainvoke_with_retry``，
所以这里直接驱动重试守卫，用 ``httpx.MockTransport`` 模拟网关，真实计时（退避缩短到毫秒级）。
记录见 ``docs/mode/子代理5a压测记录.md``。
"""

from __future__ import annotations

import asyncio
import time
import unittest
from collections.abc import Callable
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import llm_retry
from app.agent.constants import LLM_RETRY_BACKOFF_SECONDS, RETRY_SOURCE_AGENT
from app.agent.llm_retry import LLMRetryExhausted, ainvoke_with_retry, classify_llm_error
from app.llm.proxy.errors import BackendProxyHttpError, error_from_response

RATE_LIMITED = "PROVIDER_RATE_LIMITED"
HTTP_TOO_MANY = 429
HTTP_OK = 200
FAST_BACKOFF = (0.05, 0.1)
CONCURRENCY = 6
GATEWAY_URL = "https://gateway.invalid/v1/chat"


def _envelope(*, retryable: bool | None) -> dict:
    error: dict = {"code": RATE_LIMITED, "message": "rate limited by provider"}
    if retryable is not None:
        error["retryable"] = retryable
    return {"error": error}


def _gateway(failures: int, *, retryable: bool | None = True) -> tuple[httpx.AsyncClient, list[int]]:
    """前 ``failures`` 次回 429，之后回 200；返回客户端与每次请求的状态码序列。"""
    seen: list[int] = []

    def handle(_request: httpx.Request) -> httpx.Response:
        status = HTTP_TOO_MANY if len(seen) < failures else HTTP_OK
        seen.append(status)
        if status == HTTP_TOO_MANY:
            return httpx.Response(status, json=_envelope(retryable=retryable))
        return httpx.Response(status, json={"content": "ok"})

    return httpx.AsyncClient(transport=httpx.MockTransport(handle)), seen


def _invoke(client: httpx.AsyncClient) -> Callable[[], object]:
    async def call() -> str:
        response = await client.post(GATEWAY_URL)
        if response.status_code != HTTP_OK:
            raise error_from_response(response)
        return response.json()["content"]

    return call


class TestGatewayRateLimit(unittest.IsolatedAsyncioTestCase):
    def test_429_envelope_parses_to_retryable_rate_limit(self) -> None:
        error = error_from_response(httpx.Response(HTTP_TOO_MANY, json=_envelope(retryable=True)))
        self.assertIsInstance(error, BackendProxyHttpError)
        self.assertEqual((error.info.status, error.info.code), (HTTP_TOO_MANY, RATE_LIMITED))
        self.assertTrue(classify_llm_error(error))

    def test_429_without_retryable_flag_fails_closed(self) -> None:
        for retryable in (None, False):
            with self.subTest(retryable=retryable):
                error = error_from_response(httpx.Response(HTTP_TOO_MANY, json=_envelope(retryable=retryable)))
                self.assertFalse(classify_llm_error(error))

    async def test_rate_limit_backs_off_then_recovers(self) -> None:
        client, seen = _gateway(failures=len(FAST_BACKOFF))
        started = time.monotonic()
        with patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit:
            result = await ainvoke_with_retry(_invoke(client), source=RETRY_SOURCE_AGENT, backoff=FAST_BACKOFF)
        elapsed = time.monotonic() - started
        self.assertEqual(result, "ok")
        self.assertEqual(seen, [HTTP_TOO_MANY, HTTP_TOO_MANY, HTTP_OK])
        self.assertGreaterEqual(elapsed, sum(FAST_BACKOFF))
        delays = [call.args[0]["delay_seconds"] for call in emit.await_args_list]
        self.assertEqual(delays, list(FAST_BACKOFF))
        # 前端重试提示拿到的是状态码文案与异常类型（信封里的 code 不进 message）。
        for call in emit.await_args_list:
            self.assertIn(f"HTTP {HTTP_TOO_MANY}", call.args[0]["message"])
            self.assertEqual(call.args[0]["error_type"], BackendProxyHttpError.__name__)
        print(f"[5a-ratelimit] recover attempts={len(seen)} elapsed_ms={elapsed * 1000:.0f}")

    async def test_default_budget_uses_main_backoff_sequence(self) -> None:
        client, seen = _gateway(failures=len(LLM_RETRY_BACKOFF_SECONDS))
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()) as sleep,
        ):
            self.assertEqual(await ainvoke_with_retry(_invoke(client), source=RETRY_SOURCE_AGENT), "ok")
        self.assertEqual([call.args[0] for call in sleep.await_args_list], list(LLM_RETRY_BACKOFF_SECONDS))
        self.assertEqual(len(seen), len(LLM_RETRY_BACKOFF_SECONDS) + 1)

    async def test_exhausted_budget_surfaces_structured_error(self) -> None:
        client, seen = _gateway(failures=len(FAST_BACKOFF) + 1)
        with patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()):
            with self.assertRaises(LLMRetryExhausted) as ctx:
                await ainvoke_with_retry(
                    _invoke(client), source=RETRY_SOURCE_AGENT, backoff=FAST_BACKOFF, structured_exhaustion=True
                )
        self.assertEqual(ctx.exception.retries, len(FAST_BACKOFF))
        cause = ctx.exception.__cause__
        self.assertIsInstance(cause, BackendProxyHttpError)
        self.assertEqual(cause.info.code, RATE_LIMITED)
        self.assertEqual(seen, [HTTP_TOO_MANY] * (len(FAST_BACKOFF) + 1))

    async def test_non_retryable_429_fails_without_retry(self) -> None:
        client, seen = _gateway(failures=1, retryable=False)
        with self.assertRaises(BackendProxyHttpError):
            await ainvoke_with_retry(_invoke(client), source=RETRY_SOURCE_AGENT, backoff=FAST_BACKOFF)
        self.assertEqual(seen, [HTTP_TOO_MANY])

    async def test_six_concurrent_callers_all_recover(self) -> None:
        gateways = [_gateway(failures=1) for _ in range(CONCURRENCY)]
        started = time.monotonic()
        with patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit:
            results = await asyncio.gather(
                *(
                    ainvoke_with_retry(_invoke(client), source=RETRY_SOURCE_AGENT, backoff=FAST_BACKOFF)
                    for client, _ in gateways
                )
            )
        elapsed = time.monotonic() - started
        self.assertEqual(results, ["ok"] * CONCURRENCY)
        self.assertEqual(emit.await_count, CONCURRENCY)
        # 各自独立退避，互不阻塞：总耗时接近一次退避而不是六次之和。
        self.assertLess(elapsed, FAST_BACKOFF[0] * CONCURRENCY)
        print(f"[5a-ratelimit] concurrent={CONCURRENCY} ok={len(results)} elapsed_ms={elapsed * 1000:.0f}")


if __name__ == "__main__":
    unittest.main()
