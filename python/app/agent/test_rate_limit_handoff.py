"""限流交接（10-29 联调）：带兜底切换的主请求遇 429 不走 2/8/30 长退避。

按生产装配驱动：``invoke_with_failover`` 包裹 ``ainvoke_with_retry``，后者带
``RateLimitHandoff(probe)``——与 ``agent_node_invoke`` 相同。网关用 ``httpx.MockTransport``
模拟，``asyncio.sleep`` 打桩记录等待时长。
"""

from __future__ import annotations

import unittest
from collections.abc import Callable
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import llm_retry, model_failover
from app.agent.constants import LLM_RETRY_BACKOFF_SECONDS, RETRY_SOURCE_AGENT
from app.agent.llm_retry import ainvoke_with_retry
from app.agent.model_failover import FailoverProbe, invoke_with_failover
from app.agent.model_failover_constants import (
    MAX_MODEL_FAILOVERS,
    RATE_LIMIT_MAX_HONORED_RETRY_AFTER_SECONDS,
)
from app.agent.rate_limit_handoff import RateLimitHandoff
from app.agent.rate_limit_types import RateLimitAction
from app.llm.proxy.errors import BackendProxyHttpError, error_from_event, error_from_response
from app.llm.proxy.retry_after import parse_retry_after_header

PRIMARY = "primary-model"
FALLBACK = "fallback-model"
GATEWAY_URL = "https://gateway.invalid/v1/chat"
SHORT_RETRY_AFTER = 2.0
LONG_RETRY_AFTER = 60.0


def _rate_limited(retry_after: float | None = None) -> httpx.Response:
    headers = {"Retry-After": f"{retry_after:g}"} if retry_after is not None else None
    envelope = {"error": {"code": "PROVIDER_RATE_LIMITED", "message": "slow down", "retryable": True}}
    return httpx.Response(429, json=envelope, headers=headers)


class _Gateway:
    """每个模型一份响应脚本，脚本用完后回 200；记录每次请求打到了哪个模型。"""

    def __init__(self, scripts: dict[str, list[httpx.Response]]) -> None:
        self.scripts = {key: list(value) for key, value in scripts.items()}
        self.calls: list[str] = []
        self.client = httpx.AsyncClient(transport=httpx.MockTransport(self._handle))

    def _handle(self, request: httpx.Request) -> httpx.Response:
        model = request.headers["x-model"]
        self.calls.append(model)
        script = self.scripts.get(model) or []
        return script.pop(0) if script else httpx.Response(200, json={"content": f"ok:{model}"})

    def invoke_for(self, model: str) -> Callable[[], object]:
        async def call() -> str:
            response = await self.client.post(GATEWAY_URL, headers={"x-model": model})
            if response.status_code != 200:
                raise error_from_response(response)
            return response.json()["content"]

        return call


class RateLimitHandoffTests(unittest.IsolatedAsyncioTestCase):
    async def _run(
        self, gateway: _Gateway, *, chain: list[str], tried: list[str] | None = None
    ) -> tuple[object, list[float]]:
        probe = FailoverProbe()

        async def attempt(model: str) -> object:
            return await ainvoke_with_retry(
                gateway.invoke_for(model),
                source=RETRY_SOURCE_AGENT,
                model_key=model,
                rate_limit=RateLimitHandoff(probe),
            )

        async def window_of(_key: str) -> int:
            return 0

        async def enabled() -> set[str]:
            return set(chain) | {PRIMARY}

        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry, "record_llm_retry"),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()) as sleep,
            patch.object(model_failover, "emit_custom_event", new=AsyncMock()),
        ):
            result, _model, _failed = await invoke_with_failover(
                attempt,
                model_id=PRIMARY,
                tried=tried or [],
                source=RETRY_SOURCE_AGENT,
                window_of=window_of,
                enabled_loader=enabled,
                chain_loader=lambda: list(chain),
                probe=probe,
            )
        return result, [call.args[0] for call in sleep.await_args_list]

    async def test_429_switches_to_fallback_immediately(self) -> None:
        gateway = _Gateway({PRIMARY: [_rate_limited()]})
        result, sleeps = await self._run(gateway, chain=[FALLBACK])
        self.assertEqual(result, f"ok:{FALLBACK}")
        self.assertEqual(gateway.calls, [PRIMARY, FALLBACK])
        self.assertEqual(sleeps, [])

    async def test_429_with_short_retry_after_waits_once_on_same_model(self) -> None:
        gateway = _Gateway({PRIMARY: [_rate_limited(SHORT_RETRY_AFTER)]})
        result, sleeps = await self._run(gateway, chain=[FALLBACK])
        self.assertEqual(result, f"ok:{PRIMARY}")
        self.assertEqual(gateway.calls, [PRIMARY, PRIMARY])
        self.assertEqual(sleeps, [SHORT_RETRY_AFTER])

    async def test_short_retry_after_is_honored_only_once_then_switches(self) -> None:
        gateway = _Gateway({PRIMARY: [_rate_limited(SHORT_RETRY_AFTER), _rate_limited(SHORT_RETRY_AFTER)]})
        result, sleeps = await self._run(gateway, chain=[FALLBACK])
        self.assertEqual(result, f"ok:{FALLBACK}")
        self.assertEqual(gateway.calls, [PRIMARY, PRIMARY, FALLBACK])
        self.assertEqual(sleeps, [SHORT_RETRY_AFTER])

    async def test_429_with_long_retry_after_switches_without_waiting(self) -> None:
        self.assertGreater(LONG_RETRY_AFTER, RATE_LIMIT_MAX_HONORED_RETRY_AFTER_SECONDS)
        gateway = _Gateway({PRIMARY: [_rate_limited(LONG_RETRY_AFTER)]})
        result, sleeps = await self._run(gateway, chain=[FALLBACK])
        self.assertEqual(result, f"ok:{FALLBACK}")
        self.assertEqual(gateway.calls, [PRIMARY, FALLBACK])
        self.assertEqual(sleeps, [])

    async def test_no_candidate_falls_back_to_regular_backoff(self) -> None:
        gateway = _Gateway({PRIMARY: [_rate_limited()] * len(LLM_RETRY_BACKOFF_SECONDS)})
        result, sleeps = await self._run(gateway, chain=[])
        self.assertEqual(result, f"ok:{PRIMARY}")
        self.assertEqual(gateway.calls, [PRIMARY] * (len(LLM_RETRY_BACKOFF_SECONDS) + 1))
        self.assertEqual(sleeps, list(LLM_RETRY_BACKOFF_SECONDS))

    async def test_switch_budget_used_up_falls_back_to_regular_backoff(self) -> None:
        exhausted = [f"earlier-{index}" for index in range(MAX_MODEL_FAILOVERS)]
        gateway = _Gateway({PRIMARY: [_rate_limited()]})
        result, sleeps = await self._run(gateway, chain=[FALLBACK], tried=exhausted)
        self.assertEqual(result, f"ok:{PRIMARY}")
        self.assertEqual(gateway.calls, [PRIMARY, PRIMARY])
        self.assertEqual(sleeps, [LLM_RETRY_BACKOFF_SECONDS[0]])

    async def test_transient_5xx_keeps_regular_backoff(self) -> None:
        overloaded = httpx.Response(502, json={"error": {"code": "PROVIDER_OVERLOADED", "retryable": True}})
        gateway = _Gateway({PRIMARY: [overloaded]})
        result, sleeps = await self._run(gateway, chain=[FALLBACK])
        self.assertEqual(result, f"ok:{PRIMARY}")
        self.assertEqual(sleeps, [LLM_RETRY_BACKOFF_SECONDS[0]])

    async def test_unbound_probe_never_switches(self) -> None:
        verdict = await RateLimitHandoff(FailoverProbe()).verdict(error_from_response(_rate_limited()))
        self.assertIs(verdict.action, RateLimitAction.BACKOFF)


class RetryAfterParsingTests(unittest.TestCase):
    def test_header_seconds_and_http_date(self) -> None:
        self.assertEqual(parse_retry_after_header("3"), 3.0)
        self.assertEqual(parse_retry_after_header("Wed, 21 Oct 2015 07:28:00 GMT"), 0.0)
        for invalid in (None, "", "soon", "-1"):
            with self.subTest(value=invalid):
                self.assertIsNone(parse_retry_after_header(invalid))

    def test_header_wins_over_envelope_fields(self) -> None:
        response = httpx.Response(
            429, json={"error": {"code": "QUOTA_EXHAUSTED", "retry_after": 3600}}, headers={"Retry-After": "1"}
        )
        self.assertEqual(error_from_response(response).info.retry_after_seconds, 1.0)

    def test_envelope_fields_seconds_and_millis(self) -> None:
        seconds = httpx.Response(429, json={"error": {"code": "QUOTA_EXHAUSTED", "retry_after": 3600}})
        millis = httpx.Response(429, json={"error": {"code": "PROVIDER_RATE_LIMITED", "retry_after_ms": 1500}})
        self.assertEqual(error_from_response(seconds).info.retry_after_seconds, 3600.0)
        self.assertEqual(error_from_response(millis).info.retry_after_seconds, 1.5)
        self.assertIsNone(error_from_response(_rate_limited()).info.retry_after_seconds)

    def test_sse_error_frame_carries_retry_after(self) -> None:
        frame = {"type": "error", "code": "PROVIDER_RATE_LIMITED", "status": 429, "retry_after": 2}
        error = error_from_event(frame)
        assert isinstance(error, BackendProxyHttpError)
        self.assertEqual(error.info.retry_after_seconds, 2.0)
        self.assertNotIn("retry_after_seconds", error.info.as_payload())


if __name__ == "__main__":
    unittest.main()
