"""LLM 调用守护单测（问题 1B）：错误分类、退避重试、事件派发、重试耗尽。

覆盖成功 / 失败 / 边界三路径（测试规范 §十）：
- classify_llm_error：类型级（httpx / asyncio 超时）与文本特征级分类，
  非瞬时错误（4xx / 上下文超限）不重试；
- ainvoke_with_retry：首次成功零重试零事件；瞬时错误重试后恢复（事件
  payload 字段齐全）；非瞬时错误立即抛；重试耗尽抛最后一次异常。
"""

from __future__ import annotations

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import llm_retry
from app.agent.constants import (
    CHUNKED_WRITE_REPAIR_MIN_ARGS_CHARS,
    CHUNKED_WRITE_REPAIR_PROMPT,
    IDENTICAL_TRUNCATION_STOP_AFTER,
    LLM_RETRY_BACKOFF_SECONDS,
    MAX_TOOL_CALL_REPAIR_ATTEMPTS,
    RETRY_SOURCE_AGENT,
)
from app.agent.llm_retry import (
    LLMRetryExhausted,
    ainvoke_with_retry,
    classify_llm_error,
    classify_truncation_repairable,
)
from app.agent.llm_truncation_repair import ainvoke_with_truncation_repair
from app.llm.proxy.errors import BackendProxyHttpError, UpstreamErrorInfo
from app.llm.proxy.tool_call_guard import IncompleteToolCallError
from app.primitives.messages import HumanMessage


class TestClassifyLlmError(unittest.TestCase):
    def test_httpx_timeouts_are_retryable_by_type(self) -> None:
        self.assertTrue(classify_llm_error(httpx.ReadTimeout("read timed out")))
        self.assertTrue(classify_llm_error(httpx.ConnectTimeout("connect timed out")))
        self.assertTrue(classify_llm_error(httpx.RemoteProtocolError("peer closed connection")))
        self.assertTrue(classify_llm_error(TimeoutError()))

    def test_wrapped_backend_error_text_is_retryable_by_marker(self) -> None:
        # proxy/stream.py 把 DAB SSE error 帧包装成 RuntimeError 后只剩文本可判。
        self.assertTrue(classify_llm_error(RuntimeError("Backend LLM error: timeout_error ...")))
        self.assertTrue(classify_llm_error(RuntimeError("Backend LLM HTTP 502: bad gateway")))
        self.assertTrue(classify_llm_error(RuntimeError("Backend LLM error: PROVIDER_CALL_FAILED")))
        self.assertTrue(classify_llm_error(RuntimeError("upstream_disconnect mid-stream")))
        # 网关只给通用文案、不带稳定标记的形态（dev 实测 48.1s 后失败、retry=0/3）。
        self.assertTrue(classify_llm_error(RuntimeError("Backend LLM error: upstream request failed")))

    def test_incomplete_tool_call_is_retryable_by_marker(self) -> None:
        # proxy/stream.py 在 done 边界发现 tool_call args 截断时抛出的守卫错误
        # （Claude 巨型 file_create 实测），必须按链路截断归类为瞬时可重试。
        self.assertTrue(
            classify_llm_error(
                RuntimeError(
                    "incomplete_tool_call: tool 'file_create' streamed 51200 chars "
                    "of truncated non-JSON arguments before the stream terminated"
                )
            )
        )

    def test_non_transient_errors_are_not_retryable(self) -> None:
        self.assertFalse(classify_llm_error(RuntimeError("Backend LLM HTTP 401: unauthorized")))
        self.assertFalse(classify_llm_error(ValueError("context length exceeded")))
        self.assertFalse(classify_llm_error(KeyError("model")))
        self.assertFalse(classify_llm_error(RuntimeError("Backend LLM HTTP 503: USAGE_ACCOUNTING_UNAVAILABLE")))
        self.assertFalse(classify_llm_error(RuntimeError("QUOTA_EXHAUSTED")))

    def test_gateway_non_retryable_codes_win_over_transient_words_in_text_fallback(self) -> None:
        # 无结构化码的文本兜底：网关不可重试码出现即禁止重试，哪怕同段文案带 502 / timeout。
        self.assertFalse(classify_llm_error(RuntimeError("Backend LLM HTTP 502: PROVIDER_RESPONSE_INCOMPLETE")))
        self.assertFalse(classify_llm_error(RuntimeError("Backend LLM HTTP 400: INVALID_TOOL_HISTORY timeout")))
        self.assertFalse(classify_llm_error(RuntimeError("Backend LLM HTTP 503: MODEL_NOT_CALLABLE")))
        self.assertFalse(classify_llm_error(RuntimeError("Backend LLM HTTP 401: COMPANY_SCOPE_AUTH_FAILED")))

    def _dab_error(self, code: str, *, retryable: bool | None, status: int = 0) -> BackendProxyHttpError:
        return BackendProxyHttpError(
            UpstreamErrorInfo(
                status=status, category="upstream_http_error", detail=code, code=code, retryable=retryable
            )
        )

    def test_gateway_retryable_codes_are_retryable_when_dab_marks_retryable(self) -> None:
        for code in (
            "PROVIDER_CONNECT_TIMEOUT",
            "PROVIDER_READ_TIMEOUT",
            "PROVIDER_CONNECTION_FAILED",
            "PROVIDER_UPSTREAM_DISCONNECTED",
            "PROVIDER_OVERLOADED",
            "PROVIDER_CALL_FAILED",
            "PROVIDER_RATE_LIMITED",
            "PROVIDER_KEY_UNAVAILABLE",
            "MCP_TIMEOUT",
            "MCP_DISCOVERY_FAILED",
            "MCP_TOOL_CALL_FAILED",
            "MODEL_HUB_TIMEOUT",
            "MODEL_HUB_UNAVAILABLE",
            "UPSTREAM_DISCONNECT",
            "4822",
            # 旧网关无 code 时 DAB 把 error.type 当 code 透传的兜底形态。
            "timeout_error",
            "upstream_disconnect",
            "overloaded_error",
        ):
            with self.subTest(code=code):
                self.assertTrue(classify_llm_error(self._dab_error(code, retryable=True, status=502)))
                # DAB 未标 retryable ⇒ fail-closed。
                self.assertFalse(classify_llm_error(self._dab_error(code, retryable=None, status=502)))

    def test_gateway_non_retryable_codes_never_retry_even_if_marked_retryable(self) -> None:
        for code in (
            "PROVIDER_RESPONSE_INCOMPLETE",
            "INVALID_TOOL_HISTORY",
            "CONTEXT_TIER_LIMIT_EXCEEDED",
            "MODEL_NOT_FOUND",
            "MODEL_NOT_AVAILABLE",
            "MODEL_NOT_CALLABLE",
            "PROVIDER_AUTH_FAILED",
            "IDEMPOTENCY_STREAM_NOT_REPLAYABLE",
            "IDEMPOTENCY_KEY_EXPIRED",
            "COMPANY_SCOPE_FORBIDDEN",
            "VALIDATION_ERROR",
            "UNSUPPORTED_MEDIA_TYPE",
            "FUTURE_UNKNOWN_CODE",
        ):
            with self.subTest(code=code):
                self.assertFalse(classify_llm_error(self._dab_error(code, retryable=True, status=502)))
                self.assertFalse(classify_llm_error(self._dab_error(code, retryable=False, status=502)))


class TestAinvokeWithRetry(unittest.IsolatedAsyncioTestCase):
    async def test_first_attempt_success_emits_nothing(self) -> None:
        invoke = AsyncMock(return_value="ok")
        with patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit:
            result = await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertEqual(result, "ok")
        self.assertEqual(invoke.await_count, 1)
        emit.assert_not_awaited()

    async def test_transient_error_retries_then_recovers(self) -> None:
        invoke = AsyncMock(side_effect=[httpx.ReadTimeout("read timed out"), "recovered"])
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit,
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()) as sleep,
        ):
            result = await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT, thread_id="t1", model_key="m1")
        self.assertEqual(result, "recovered")
        self.assertEqual(invoke.await_count, 2)
        emit.assert_awaited_once()
        payload = emit.await_args.args[0]
        self.assertEqual(payload["source"], RETRY_SOURCE_AGENT)
        self.assertEqual(payload["attempt"], 1)
        self.assertEqual(payload["max_attempts"], len(LLM_RETRY_BACKOFF_SECONDS))
        self.assertEqual(payload["delay_seconds"], LLM_RETRY_BACKOFF_SECONDS[0])
        self.assertEqual(payload["error_type"], "ReadTimeout")
        sleep.assert_awaited_once_with(LLM_RETRY_BACKOFF_SECONDS[0])

    async def test_non_transient_error_raises_immediately(self) -> None:
        invoke = AsyncMock(side_effect=ValueError("context length exceeded"))
        with patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit:
            with self.assertRaises(ValueError):
                await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertEqual(invoke.await_count, 1)
        emit.assert_not_awaited()

    async def test_empty_backoff_disables_retry_fast_fails(self) -> None:
        # harness 辅助节点预算 backoff=() ⇒ 0 次重试:即便瞬时错误也立即抛出,
        # 不白等退避(根因复盘:确定性 502 重发无意义)。
        invoke = AsyncMock(side_effect=httpx.ReadTimeout("read timed out"))
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit,
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()) as sleep,
        ):
            with self.assertRaises(httpx.ReadTimeout):
                await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT, backoff=())
        self.assertEqual(invoke.await_count, 1)
        emit.assert_not_awaited()
        sleep.assert_not_awaited()

    async def test_custom_backoff_limits_retry_count(self) -> None:
        # 自定义预算 (0.1,) ⇒ 最多 1 次重试,与主回答 (2,8,30) 解耦。
        invoke = AsyncMock(side_effect=[httpx.ReadTimeout("t"), "recovered"])
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit,
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()) as sleep,
        ):
            result = await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT, backoff=(0.1,))
        self.assertEqual(result, "recovered")
        self.assertEqual(invoke.await_count, 2)
        self.assertEqual(emit.await_count, 1)
        emit_payload = emit.await_args.args[0]
        self.assertEqual(emit_payload["max_attempts"], 1)
        sleep.assert_awaited_once_with(0.1)

    async def test_retry_budget_exhausted_raises_last_error(self) -> None:
        max_retries = len(LLM_RETRY_BACKOFF_SECONDS)
        invoke = AsyncMock(side_effect=httpx.ReadTimeout("still timing out"))
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as emit,
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            with self.assertRaises(httpx.ReadTimeout):
                await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        # 首次调用 + max_retries 次重试，全部失败后原样抛出。
        self.assertEqual(invoke.await_count, 1 + max_retries)
        self.assertEqual(emit.await_count, max_retries)

    async def test_structured_exhaustion_preserves_recovery_fields(self) -> None:
        invoke = AsyncMock(side_effect=httpx.ReadTimeout("secret upstream detail"))
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            with self.assertRaises(LLMRetryExhausted) as ctx:
                await ainvoke_with_retry(
                    invoke,
                    source=RETRY_SOURCE_AGENT,
                    thread_id="thread-1",
                    model_key="test-model",
                    structured_exhaustion=True,
                )
        self.assertEqual(ctx.exception.thread_id, "thread-1")
        self.assertEqual(ctx.exception.model_key, "test-model")
        self.assertEqual(ctx.exception.source, RETRY_SOURCE_AGENT)
        self.assertEqual(ctx.exception.retries, len(LLM_RETRY_BACKOFF_SECONDS))
        self.assertEqual(ctx.exception.error_type, "ReadTimeout")


class TestClassifyTruncationRepairable(unittest.TestCase):
    def test_truncation_markers_are_repairable(self) -> None:
        self.assertTrue(
            classify_truncation_repairable(
                RuntimeError("Backend LLM error: max_tokens_truncated: model output hit ...")
            )
        )
        self.assertTrue(
            classify_truncation_repairable(RuntimeError("incomplete_tool_call: tool 'file_create' streamed ..."))
        )

    def test_other_errors_are_not_repairable(self) -> None:
        self.assertFalse(classify_truncation_repairable(httpx.ReadTimeout("read timed out")))
        self.assertFalse(classify_truncation_repairable(ValueError("context length exceeded")))
        self.assertFalse(classify_truncation_repairable(RuntimeError("upstream_disconnect mid-stream")))


class TestAinvokeWithTruncationRepair(unittest.IsolatedAsyncioTestCase):
    """分块纠偏路径（P1）：截断失败注入纠偏消息重发，超限原样抛出。"""

    _BASE_MESSAGES = [HumanMessage(content="build a giant html")]
    _MAX_TOKENS_ERR = RuntimeError("Backend LLM error: max_tokens_truncated: response is truncated")

    async def test_success_passthrough_no_repair(self) -> None:
        invoke = AsyncMock(return_value="ok")
        result = await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        self.assertEqual(result, "ok")
        self.assertEqual(invoke.await_count, 1)
        # 首次调用用原始消息，未注入纠偏。
        self.assertEqual(invoke.await_args.args[0], self._BASE_MESSAGES)

    async def test_max_tokens_failure_injects_repair_prompt_then_recovers(self) -> None:
        invoke = AsyncMock(side_effect=[self._MAX_TOKENS_ERR, "recovered"])
        result = await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        self.assertEqual(result, "recovered")
        self.assertEqual(invoke.await_count, 2)
        repaired_messages = invoke.await_args.args[0]
        # 纠偏消息追加在原始消息之后，内容为分块补全指令。
        self.assertEqual(len(repaired_messages), len(self._BASE_MESSAGES) + 1)
        self.assertEqual(repaired_messages[-1].content, CHUNKED_WRITE_REPAIR_PROMPT)

    async def test_repair_prompt_not_duplicated_across_attempts(self) -> None:
        invoke = AsyncMock(side_effect=[self._MAX_TOKENS_ERR, self._MAX_TOKENS_ERR, "ok"])
        result = await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        self.assertEqual(result, "ok")
        # 第二次纠偏仍是"原始消息 + 1 条纠偏"，不会累积多条纠偏消息。
        repaired_messages = invoke.await_args.args[0]
        self.assertEqual(len(repaired_messages), len(self._BASE_MESSAGES) + 1)

    async def test_repair_attempts_exhausted_raises_visible_error(self) -> None:
        invoke = AsyncMock(side_effect=self._MAX_TOKENS_ERR)
        with self.assertRaises(RuntimeError) as ctx:
            await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        self.assertIn("max_tokens_truncated", str(ctx.exception))
        # 首次调用 + MAX_TOOL_CALL_REPAIR_ATTEMPTS 次纠偏重发。
        self.assertEqual(invoke.await_count, 1 + MAX_TOOL_CALL_REPAIR_ATTEMPTS)

    async def test_incomplete_tool_call_retries_verbatim_before_repair(self) -> None:
        """incomplete_tool_call 是可重试标记：先由内层守卫原样重发；全部仍
        截断后才升级到纠偏注入。"""
        incomplete_err = RuntimeError("incomplete_tool_call: tool 'file_create' truncated")
        inner_attempts = 1 + len(LLM_RETRY_BACKOFF_SECONDS)
        # 内层重试全部失败一轮（inner_attempts 次），纠偏后第一次成功。
        invoke = AsyncMock(side_effect=[*([incomplete_err] * inner_attempts), "ok"])
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            result = await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        self.assertEqual(result, "ok")
        self.assertEqual(invoke.await_count, inner_attempts + 1)
        self.assertEqual(invoke.await_args.args[0][-1].content, CHUNKED_WRITE_REPAIR_PROMPT)

    @staticmethod
    def _truncated(args_len: int) -> IncompleteToolCallError:
        return IncompleteToolCallError(
            f"incomplete_tool_call: tool 'text_file' streamed {args_len} chars",
            tool_name="text_file",
            args_len=args_len,
        )

    # 超过分块纠偏门槛的截断长度（短参数截断不走纠偏，见下方专门的用例）。
    _LONG_ARGS = CHUNKED_WRITE_REPAIR_MIN_ARGS_CHARS + 1

    async def test_identical_truncation_stops_verbatim_retries_early(self) -> None:
        """同一处截断连续出现即停止原样重发，直接进入纠偏。"""
        same = self._truncated(self._LONG_ARGS)
        invoke = AsyncMock(side_effect=[same, same, "ok"])
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            result = await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        self.assertEqual(result, "ok")
        self.assertEqual(invoke.await_count, IDENTICAL_TRUNCATION_STOP_AFTER + 1)
        self.assertEqual(invoke.await_args.args[0][-1].content, CHUNKED_WRITE_REPAIR_PROMPT)

    async def test_varying_truncation_keeps_normal_retry_budget(self) -> None:
        """截断位置每次不同（像网络抖动）时仍走完整的原样重试预算。"""
        errors = [self._truncated(100 + i) for i in range(len(LLM_RETRY_BACKOFF_SECONDS))]
        invoke = AsyncMock(side_effect=[*errors, "ok"])
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            result = await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertEqual(result, "ok")
        self.assertEqual(invoke.await_count, len(LLM_RETRY_BACKOFF_SECONDS) + 1)

    async def test_repair_that_truncates_at_same_point_gives_up(self) -> None:
        """纠偏后仍断在同一处：不再进行下一轮纠偏。"""
        invoke = AsyncMock(side_effect=self._truncated(self._LONG_ARGS))
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            with self.assertRaises(IncompleteToolCallError):
                await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        # 首轮 + 一轮纠偏，每轮在第二次相同截断时停。
        self.assertEqual(invoke.await_count, 2 * IDENTICAL_TRUNCATION_STOP_AFTER)

    async def test_short_truncation_raises_without_chunked_repair(self) -> None:
        """几百字符的参数断掉不是输出过长：原样重发停下后直接抛出，不注入骨架纠偏。"""
        invoke = AsyncMock(side_effect=self._truncated(366))
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            with self.assertRaises(IncompleteToolCallError):
                await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        self.assertEqual(invoke.await_count, IDENTICAL_TRUNCATION_STOP_AFTER)
        for call in invoke.await_args_list:
            self.assertNotIn(CHUNKED_WRITE_REPAIR_PROMPT, [getattr(m, "content", "") for m in call.args[0]])

    async def test_non_truncation_error_raises_without_repair(self) -> None:
        invoke = AsyncMock(side_effect=ValueError("context length exceeded"))
        with self.assertRaises(ValueError):
            await ainvoke_with_truncation_repair(invoke, list(self._BASE_MESSAGES), source=RETRY_SOURCE_AGENT)
        self.assertEqual(invoke.await_count, 1)


if __name__ == "__main__":
    unittest.main()
