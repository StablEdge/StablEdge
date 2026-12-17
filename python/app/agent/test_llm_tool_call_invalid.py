"""DAB `UPSTREAM_TOOL_CALL_INVALID`（上游返回无名 tool_use）的分类、重试一次与撤回事件。

- 流式 error 帧与非流式 HTTP 502 两条入口解析出同一份结构化信封，同口径判为可自动重试、不切兜底模型；
- `ainvoke_with_retry` 对它只自动重试一次（低于主回答 3 次退避预算），第二次失败原样抛出；
- 每次失败都先派发 `llm_attempt_retract`（前端据此撤回失败那次尝试已外发的段）；其他码不派发。
"""

from __future__ import annotations

import json
import unittest
from unittest.mock import AsyncMock, patch

import httpx

from app.agent import llm_attempt_policy, llm_retry
from app.agent.constants import LLM_RETRY_BACKOFF_SECONDS, RETRY_SOURCE_AGENT
from app.agent.llm_retry import LLMRetryExhausted, ainvoke_with_retry, classify_llm_error
from app.agent.llm_retry_codes import CODE_UPSTREAM_TOOL_CALL_INVALID, CUSTOM_EVENT_LLM_ATTEMPT_RETRACT
from app.agent.model_failover import classify_failover_reason, invoke_with_failover
from app.llm.proxy.errors import (
    BackendProxyHttpError,
    error_from_event,
    error_from_response,
    structured_error_payload,
)
from app.llm.proxy.stream_events import _iter_event_chunks

_DETAILS = {"reason": "empty_tool_name", "block_index": 1}
_HTTP_BAD_GATEWAY = 502


def _envelope() -> dict:
    """DAB efc0f44 契约的公共字段（非流式 detail 与流式帧相同，只是没有 type / error）。

    upstream_service 的取值不参与任何判断，用占位值；revisions 原样带上，只验证不报错。
    """
    return {
        "code": CODE_UPSTREAM_TOOL_CALL_INVALID,
        "message": "upstream returned a tool_use block with an empty name",
        "retryable": True,
        "upstream_service": "any-upstream",
        "details": dict(_DETAILS),
        "request_id": "req-1",
        "attempt_id": "att-1",
        "revisions": {"skill_catalog": 7},
    }


def _stream_event() -> dict:
    return {"type": "error", "error": "upstream returned a tool_use block with an empty name", **_envelope()}


def _stream_error() -> BackendProxyHttpError:
    exc = error_from_event(_stream_event())
    assert isinstance(exc, BackendProxyHttpError)
    return exc


def _non_stream_error() -> BackendProxyHttpError:
    return error_from_response(httpx.Response(_HTTP_BAD_GATEWAY, json={"detail": _envelope()}))


def _dab_error(code: str) -> BackendProxyHttpError:
    return error_from_event({"type": "error", "error": code, "code": code, "retryable": True})  # type: ignore[return-value]


class TestClassification(unittest.TestCase):
    def _assert_classified(self, exc: BackendProxyHttpError) -> None:
        self.assertEqual(exc.info.code, CODE_UPSTREAM_TOOL_CALL_INVALID)
        self.assertIs(exc.info.retryable, True)
        self.assertTrue(classify_llm_error(exc))
        # 换模型只会掩盖问题：不进兜底切换。
        self.assertIsNone(classify_failover_reason(exc))
        # details 不进信封、不外发（不展示、不进模型上下文）。
        self.assertNotIn("empty_tool_name", json.dumps(structured_error_payload(exc)))

    def test_stream_error_frame_classifies_by_code(self) -> None:
        self._assert_classified(_stream_error())

    def test_non_stream_502_classifies_by_code(self) -> None:
        exc = _non_stream_error()
        self._assert_classified(exc)
        self.assertEqual(exc.status, _HTTP_BAD_GATEWAY)

    def test_classification_ignores_reason_and_upstream_service(self) -> None:
        """只按 code 判断：换掉 details.reason / upstream_service 不影响结果。"""
        event = {**_stream_event(), "details": {"reason": "future_reason"}, "upstream_service": "other"}
        self._assert_classified(error_from_event(event))  # type: ignore[arg-type]

    def test_dab_not_marking_retryable_fails_closed(self) -> None:
        exc = error_from_event({"type": "error", "code": CODE_UPSTREAM_TOOL_CALL_INVALID, "retryable": False})
        self.assertFalse(classify_llm_error(exc))

    def test_stream_error_frame_raises_structured_error(self) -> None:
        # 带 revisions 的完整契约帧：revisions 由既有的版本号透传记下，解析不报错。
        with self.assertRaises(BackendProxyHttpError) as ctx:
            list(_iter_event_chunks(_stream_event(), {}))
        self.assertEqual(ctx.exception.info.code, CODE_UPSTREAM_TOOL_CALL_INVALID)


class TestRetryOnce(unittest.IsolatedAsyncioTestCase):
    async def _run(self, invoke: AsyncMock, **kwargs) -> tuple[AsyncMock, AsyncMock]:
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()) as retry_event,
            patch.object(llm_attempt_policy, "emit_custom_event", new=AsyncMock()) as custom_event,
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
        ):
            try:
                await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT, **kwargs)
            finally:
                self.retry_payloads = [call.args[0] for call in retry_event.await_args_list]
        return retry_event, custom_event

    def _retract_events(self, custom_event: AsyncMock) -> list[tuple[str, dict]]:
        return [(call.args[0], call.args[1]) for call in custom_event.await_args_list]

    async def test_recovers_after_one_retry_and_retracts_failed_attempt(self) -> None:
        invoke = AsyncMock(side_effect=[_stream_error(), "ok"])
        retry_event, custom_event = await self._run(invoke)
        self.assertEqual(invoke.await_count, 2)
        self.assertEqual(retry_event.await_count, 1)
        self.assertEqual(self.retry_payloads[0]["attempt"], 1)
        self.assertEqual(self.retry_payloads[0]["max_attempts"], 1)
        self.assertEqual(
            self._retract_events(custom_event),
            [(CUSTOM_EVENT_LLM_ATTEMPT_RETRACT, {"code": CODE_UPSTREAM_TOOL_CALL_INVALID})],
        )

    async def test_second_failure_is_raised_without_further_retries(self) -> None:
        second = _non_stream_error()
        invoke = AsyncMock(side_effect=[_stream_error(), second, "never"])
        with self.assertRaises(BackendProxyHttpError) as ctx:
            await self._run(invoke)
        self.assertIs(ctx.exception, second)
        self.assertEqual(invoke.await_count, 2)
        self.assertEqual(len(self.retry_payloads), 1)

    async def test_both_failed_attempts_are_retracted(self) -> None:
        invoke = AsyncMock(side_effect=[_stream_error(), _stream_error()])
        with (
            patch.object(llm_retry, "_emit_retry_event", new=AsyncMock()),
            patch.object(llm_attempt_policy, "emit_custom_event", new=AsyncMock()) as custom_event,
            patch.object(llm_retry.asyncio, "sleep", new=AsyncMock()),
            self.assertRaises(BackendProxyHttpError),
        ):
            await ainvoke_with_retry(invoke, source=RETRY_SOURCE_AGENT)
        self.assertEqual(custom_event.await_count, 2)

    async def test_structured_exhaustion_wraps_second_failure(self) -> None:
        invoke = AsyncMock(side_effect=[_stream_error(), _stream_error()])
        with self.assertRaises(LLMRetryExhausted) as ctx:
            await self._run(invoke, structured_exhaustion=True)
        self.assertEqual(ctx.exception.retries, 1)

    async def test_other_codes_keep_full_backoff_budget_and_no_retract(self) -> None:
        failures = [_dab_error("PROVIDER_READ_TIMEOUT") for _ in LLM_RETRY_BACKOFF_SECONDS]
        invoke = AsyncMock(side_effect=[*failures, "ok"])
        retry_event, custom_event = await self._run(invoke)
        self.assertEqual(invoke.await_count, len(LLM_RETRY_BACKOFF_SECONDS) + 1)
        self.assertEqual(
            [p["max_attempts"] for p in self.retry_payloads], [len(LLM_RETRY_BACKOFF_SECONDS)] * len(failures)
        )
        custom_event.assert_not_awaited()

    async def test_cap_counts_only_its_own_code(self) -> None:
        """先有一次别的瞬时失败，不占这个码自己的一次重试。"""
        invoke = AsyncMock(side_effect=[_dab_error("PROVIDER_READ_TIMEOUT"), _stream_error(), "ok"])
        await self._run(invoke)
        self.assertEqual(invoke.await_count, 3)
        self.assertEqual(self.retry_payloads[1]["max_attempts"], self.retry_payloads[1]["attempt"])

    async def test_aux_nodes_without_budget_do_not_retry(self) -> None:
        invoke = AsyncMock(side_effect=[_stream_error(), "ok"])
        with self.assertRaises(BackendProxyHttpError):
            await self._run(invoke, backoff=())
        self.assertEqual(invoke.await_count, 1)


class TestNoModelFailover(unittest.IsolatedAsyncioTestCase):
    async def test_failover_loop_raises_without_switching(self) -> None:
        invoke = AsyncMock(side_effect=_stream_error())
        enabled = AsyncMock(return_value={"model-a", "model-b"})
        with (
            patch("app.agent.model_failover.emit_custom_event", new=AsyncMock()) as failover_event,
            self.assertRaises(BackendProxyHttpError),
        ):
            await invoke_with_failover(
                invoke,
                model_id="model-a",
                source=RETRY_SOURCE_AGENT,
                window_of=AsyncMock(return_value=0),
                enabled_loader=enabled,
                chain_loader=lambda: ["model-b"],
            )
        invoke.assert_awaited_once_with("model-a")
        failover_event.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
