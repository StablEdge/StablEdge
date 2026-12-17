"""被网关压成参数错误码的上下文超长兜底（10-29 联调 J-5）：识别、改判与下游行为。"""

from __future__ import annotations

import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import model_failover
from app.agent.llm_retry import classify_llm_error
from app.agent.model_failover import classify_failover_reason, invoke_with_failover
from app.agent.model_failover_constants import (
    CONTEXT_OVERFLOW_TEXT_MARKERS,
    CONTEXT_OVERFLOW_WIRE_CODE,
    FAILOVER_REASON_CONTEXT_OVERFLOW,
)
from app.llm.proxy.context_overflow import is_masked_context_overflow
from app.llm.proxy.errors import (
    BackendProxyHttpError,
    UpstreamErrorInfo,
    error_from_event,
    error_from_response,
    structured_error_payload,
)

OPENAI_DETAIL = "This model's maximum context length is 131072 tokens. However, you requested 140000 tokens."
PROVIDER_DETAILS = (
    OPENAI_DETAIL,
    "context_length_exceeded",
    "prompt is too long: 210000 tokens > 200000 maximum",
    "input length and `max_tokens` exceed context limit: 190000 + 32000 > 200000",
    "<400> InternalError.Algo.InvalidParameter: Range of input length should be [1, 129024]",
    "Invalid request: Your request exceeded model token limit: 131072",
    "The input token count (1100000) exceeds the maximum number of tokens allowed (1048576).",
)
PLAIN_PARAMETER_DETAILS = (
    "max_tokens is too large: 300000. This model supports at most 32768 completion tokens",
    "Invalid value for 'temperature': must be between 0 and 2",
    "messages[3].content is too long",
    "tool name exceeds maximum length of 64 characters",
)


def _info(
    status: int = 400,
    code: str | None = "VALIDATION_ERROR",
    detail: str = OPENAI_DETAIL,
    *,
    upstream_http_status: int | None = 400,
    upstream_error: dict | None = None,
) -> UpstreamErrorInfo:
    return UpstreamErrorInfo(
        status=status,
        category="upstream_http_error",
        detail=detail,
        code=code,
        retryable=False,
        upstream_http_status=upstream_http_status,
        upstream_error=upstream_error,
    )


class MaskedOverflowDetectionTests(unittest.TestCase):
    def test_every_provider_wording_is_covered_by_marker_table(self) -> None:
        for detail in PROVIDER_DETAILS:
            with self.subTest(detail=detail):
                self.assertTrue(any(marker in detail.lower() for marker in CONTEXT_OVERFLOW_TEXT_MARKERS))
                self.assertTrue(is_masked_context_overflow(_info(detail=detail)))

    def test_plain_parameter_errors_are_not_overflow(self) -> None:
        for detail in PLAIN_PARAMETER_DETAILS:
            with self.subTest(detail=detail):
                self.assertFalse(is_masked_context_overflow(_info(detail=detail)))

    def test_upstream_error_snapshot_signals(self) -> None:
        by_tokens = _info(detail="bad request", upstream_error={"estimated_tokens": 9, "context_window_tokens": 8})
        by_code = _info(detail="bad request", upstream_error={"original_error_code": "context_length_exceeded"})
        within = _info(detail="bad request", upstream_error={"estimated_tokens": 8, "context_window_tokens": 8})
        self.assertTrue(is_masked_context_overflow(by_tokens))
        self.assertTrue(is_masked_context_overflow(by_code))
        self.assertFalse(is_masked_context_overflow(within))

    def test_only_parameter_class_codes_are_reinterpreted(self) -> None:
        self.assertTrue(is_masked_context_overflow(_info(code=None)))
        self.assertTrue(is_masked_context_overflow(_info(code="invalid_request_error")))
        self.assertFalse(is_masked_context_overflow(_info(code=None, status=502)))
        self.assertFalse(is_masked_context_overflow(_info(code="PROVIDER_CALL_FAILED")))
        self.assertFalse(is_masked_context_overflow(_info(code="INVALID_TOOL_HISTORY")))

    def test_auth_statuses_are_never_reinterpreted(self) -> None:
        self.assertFalse(is_masked_context_overflow(_info(status=401)))
        self.assertFalse(is_masked_context_overflow(_info(status=502, upstream_http_status=401)))
        self.assertFalse(is_masked_context_overflow(_info(status=400, upstream_http_status=403)))


class NormalizationTests(unittest.TestCase):
    def test_masked_overflow_is_recoded_and_keeps_gateway_code(self) -> None:
        error = BackendProxyHttpError(_info(upstream_error={"estimated_tokens": 140000}))
        self.assertEqual(error.info.code, CONTEXT_OVERFLOW_WIRE_CODE)
        self.assertEqual(
            error.info.upstream_error, {"original_error_code": "VALIDATION_ERROR", "estimated_tokens": 140000}
        )
        payload = structured_error_payload(error)
        self.assertEqual(payload["code"], CONTEXT_OVERFLOW_WIRE_CODE)
        self.assertEqual(payload["status"], 400)

    def test_http_envelope_and_sse_frame_both_normalized(self) -> None:
        body = {"detail": {"code": "VALIDATION_ERROR", "message": OPENAI_DETAIL, "upstream_http_status": 400}}
        response = httpx.Response(400, json=body, request=httpx.Request("POST", "https://dab.test/x"))
        frame = {"type": "error", "code": "VALIDATION_ERROR", "message": OPENAI_DETAIL, "status": 400}
        for error in (error_from_response(response), error_from_event(frame)):
            with self.subTest(error=repr(error)):
                assert isinstance(error, BackendProxyHttpError)
                self.assertEqual(error.info.code, CONTEXT_OVERFLOW_WIRE_CODE)

    def test_native_alias_unified_to_frontend_code(self) -> None:
        alias = BackendProxyHttpError(_info(code="CONTEXT_LENGTH_EXCEEDED", detail="too large"))
        self.assertEqual(alias.info.code, CONTEXT_OVERFLOW_WIRE_CODE)
        self.assertIsNone(alias.info.upstream_error)
        self.assertEqual(classify_failover_reason(alias), FAILOVER_REASON_CONTEXT_OVERFLOW)

    def test_plain_validation_error_unchanged(self) -> None:
        error = BackendProxyHttpError(_info(detail=PLAIN_PARAMETER_DETAILS[0]))
        self.assertEqual(error.info.code, "VALIDATION_ERROR")
        self.assertIsNone(error.info.upstream_error)

    def test_auth_401_mapped_to_validation_error_unchanged(self) -> None:
        error = BackendProxyHttpError(_info(status=502, upstream_http_status=401, detail="Incorrect API key"))
        self.assertEqual(error.info.code, "VALIDATION_ERROR")
        self.assertIsNone(classify_failover_reason(error))


class DownstreamBehaviourTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, behaviour: dict[str, Exception | str], windows: dict[str, int]):
        calls: list[str] = []

        async def invoke(model: str) -> str:
            calls.append(model)
            outcome = behaviour[model]
            if isinstance(outcome, Exception):
                raise outcome
            return outcome

        async def window_of(key: str) -> int:
            return windows.get(key, 0)

        emit = AsyncMock()
        with patch.object(model_failover, "emit_custom_event", emit):
            result = await invoke_with_failover(
                invoke,
                model_id="a",
                source="agent",
                window_of=window_of,
                enabled_loader=AsyncMock(return_value=set(windows)),
                chain_loader=lambda: ["small", "big"],
            )
        return result, calls, emit

    def test_classified_as_overflow_and_never_auto_retried(self) -> None:
        error = BackendProxyHttpError(_info())
        self.assertEqual(classify_failover_reason(error), FAILOVER_REASON_CONTEXT_OVERFLOW)
        self.assertFalse(classify_llm_error(error))

    async def test_masked_overflow_switches_to_bigger_window(self) -> None:
        behaviour = {"a": BackendProxyHttpError(_info()), "small": "never", "big": "ok"}
        (resp, model, failed), calls, emit = await self._run(
            behaviour, {"a": 131_072, "small": 64_000, "big": 1_000_000}
        )
        self.assertEqual((resp, model, failed, calls), ("ok", "big", ["a"], ["a", "big"]))
        self.assertEqual(emit.await_args_list[0].args[1]["reason"], FAILOVER_REASON_CONTEXT_OVERFLOW)

    async def test_native_overflow_code_path_unchanged(self) -> None:
        native = BackendProxyHttpError(_info(code="CONTEXT_TIER_LIMIT_EXCEEDED", detail="too large"))
        self.assertIsNone(native.info.upstream_error)
        (_resp, model, _failed), _calls, _emit = await self._run(
            {"a": native, "small": "never", "big": "ok"}, {"a": 131_072, "small": 64_000, "big": 1_000_000}
        )
        self.assertEqual(model, "big")

    async def test_plain_validation_error_does_not_switch(self) -> None:
        behaviour = {"a": BackendProxyHttpError(_info(detail=PLAIN_PARAMETER_DETAILS[1])), "big": "ok"}
        with self.assertRaises(BackendProxyHttpError):
            await self._run(behaviour, {"a": 131_072, "big": 1_000_000})


if __name__ == "__main__":
    unittest.main()
