from __future__ import annotations

import json

import httpx

from app.agent.llm_retry import classify_llm_error
from app.llm.proxy.errors import (
    CATEGORY_HARNESS_STALE,
    CATEGORY_INTERNAL,
    CATEGORY_LOCAL_CAS,
    CATEGORY_PROMPT_CACHE,
    CATEGORY_QUOTA_PERMISSION,
    CATEGORY_UNKNOWN,
    CATEGORY_UPSTREAM_HTTP,
    BackendProxyHttpError,
    classify_conflict,
    error_category,
    error_from_event,
    error_from_response,
    is_prompt_cache_conflict,
    log_id_digest,
    structured_error_payload,
)


def _response(
    payload: dict,
    *,
    status: int = 409,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    request = httpx.Request("POST", "https://backend.invalid/llm/chat/stream")
    return httpx.Response(status, content=json.dumps(payload), headers=headers, request=request)


def test_409_categories_are_distinct() -> None:
    assert classify_conflict(status=409, detail="stale Harness revision") == CATEGORY_HARNESS_STALE
    assert classify_conflict(status=409, code="QUOTA_STATE_CONFLICT") == CATEGORY_LOCAL_CAS
    assert classify_conflict(status=409, detail="prompt cache prefix epoch mismatch") == CATEGORY_PROMPT_CACHE
    assert classify_conflict(status=409, detail="historical cache prefix changed") == CATEGORY_PROMPT_CACHE
    assert classify_conflict(status=409, code="HISTORICAL_CACHE_PREFIX_CHANGED") == CATEGORY_PROMPT_CACHE
    assert classify_conflict(status=409, code="PERMISSION_CONFLICT") == CATEGORY_QUOTA_PERMISSION
    assert classify_conflict(status=409, detail="conflict") == CATEGORY_UNKNOWN


def test_non_409_never_uses_conflict_category() -> None:
    assert classify_conflict(status=500, detail="conflict") is None
    assert error_category(status=500, detail="backend failed") == CATEGORY_UPSTREAM_HTTP
    assert error_category(status=0, detail="ordinary exception") == CATEGORY_INTERNAL
    assert structured_error_payload(RuntimeError("ordinary exception"))["category"] == CATEGORY_INTERNAL
    upstream = error_from_response(_response({"detail": "backend failed", "code": "UPSTREAM_FAILURE"}, status=500))
    assert upstream.info.category == CATEGORY_UPSTREAM_HTTP
    assert structured_error_payload(upstream)["category"] == CATEGORY_UPSTREAM_HTTP


def test_dab_409_extracts_ids_and_redacts_sensitive_detail() -> None:
    error = error_from_response(
        _response(
            {
                "error": {
                    "code": "PROMPT_CACHE_PREFIX_CONFLICT",
                    "detail": "prefix mismatch at C:\\Users\\alice\\secret.txt api_key=top-secret",
                    "attempt_id": "attempt-2",
                }
            },
            headers={"x-request-id": "req-409"},
        )
    )

    assert error.info.category == CATEGORY_PROMPT_CACHE
    assert error.info.request_id == "req-409"
    assert error.info.attempt_id == "attempt-2"
    assert error.info.status == 409
    assert error.info.code == "PROMPT_CACHE_PREFIX_CONFLICT"
    assert "C:\\Users" not in error.info.detail
    assert "top-secret" not in error.info.detail


def test_structured_payload_does_not_expose_untrusted_json_fields() -> None:
    error = error_from_response(
        _response(
            {
                "detail": "prompt cache epoch mismatch",
                "category": CATEGORY_PROMPT_CACHE,
                "messages": [{"content": "private prompt"}],
                "image_base64": "A" * 400,
                "credential": "secret",
            }
        )
    )

    payload = structured_error_payload(error)
    serialized = json.dumps(payload)
    assert payload["status"] == 409
    assert payload["category"] == CATEGORY_PROMPT_CACHE
    assert "private prompt" not in serialized
    assert "image_base64" not in serialized
    assert "credential" not in serialized


def test_every_backend_409_is_non_retryable_even_with_transient_words() -> None:
    error = BackendProxyHttpError(
        error_from_response(_response({"detail": "prompt cache conflict after gateway disconnect"})).info
    )
    assert classify_llm_error(error) is False


def test_wrapped_backend_409_cannot_reenter_generic_retry() -> None:
    cause = error_from_response(_response({"detail": "prompt cache conflict after gateway disconnect"}))
    wrapped_with_cause = RuntimeError("outer gateway disconnect")
    wrapped_with_cause.__cause__ = cause
    wrapped_as_text = RuntimeError(str(cause))

    assert classify_llm_error(wrapped_with_cause) is False
    assert classify_llm_error(wrapped_as_text) is False


def test_sse_error_event_prefers_wire_code_over_dab_category() -> None:
    """DAB 信封同时带 `category`（粗分类）和 `code`（稳定码）时，桌面端需要的是 code。"""
    error = error_from_event(
        {
            "type": "error",
            "error": "encryption skill tool result could not be resolved",
            "status": 400,
            "category": "dab_encryption_skill",
            "code": "ENCRYPTION_SKILL_MARKER_INVALID",
            "detail": "marker payload is not JSON",
            "request_id": "req-enc",
            "provider_dispatched": False,
        }
    )
    assert isinstance(error, BackendProxyHttpError)
    assert error.info.code == "ENCRYPTION_SKILL_MARKER_INVALID"
    assert error.info.status == 400
    assert error.info.category == CATEGORY_UPSTREAM_HTTP
    assert structured_error_payload(error)["code"] == "ENCRYPTION_SKILL_MARKER_INVALID"

    drift = error_from_event(
        {
            "type": "error",
            "status": 409,
            "category": CATEGORY_PROMPT_CACHE,
            "code": "cache_prefix_drift",
            "detail": "historical cache prefix changed within the same cache epoch",
        }
    )
    assert isinstance(drift, BackendProxyHttpError)
    assert drift.info.code == "cache_prefix_drift"
    assert drift.info.category == CATEGORY_PROMPT_CACHE
    assert is_prompt_cache_conflict(drift)

    category_only = error_from_event({"type": "error", "status": 409, "category": CATEGORY_PROMPT_CACHE, "detail": "x"})
    assert isinstance(category_only, BackendProxyHttpError)
    assert category_only.info.code == CATEGORY_PROMPT_CACHE


def test_sse_error_event_keeps_structured_409_metadata() -> None:
    error = error_from_event(
        {
            "type": "error",
            "status": 409,
            "code": "PROMPT_CACHE_EPOCH_CONFLICT",
            "detail": "prompt cache epoch mismatch",
            "request_id": "req-sse",
            "attempt_id": "attempt-sse",
            "messages": [{"content": "must not escape"}],
        }
    )

    assert isinstance(error, BackendProxyHttpError)
    assert error.info.category == CATEGORY_PROMPT_CACHE
    assert error.info.status == 409
    assert error.info.detail == "prompt cache epoch mismatch"
    assert error.info.code == "PROMPT_CACHE_EPOCH_CONFLICT"
    assert error.info.request_id == "req-sse"
    assert error.info.attempt_id == "attempt-sse"
    assert classify_llm_error(error) is False


def test_prefix_drift_409_is_recognized_through_wrappers() -> None:
    drift = error_from_response(
        _response(
            {
                "code": "cache_prefix_drift",
                "detail": "historical cache prefix changed within the same cache epoch",
            }
        )
    )
    wrapped_with_cause = RuntimeError("agent call failed")
    wrapped_with_cause.__cause__ = drift

    assert drift.info.category == CATEGORY_PROMPT_CACHE
    assert is_prompt_cache_conflict(drift)
    assert is_prompt_cache_conflict(wrapped_with_cause)
    assert is_prompt_cache_conflict(RuntimeError(str(drift)))


def test_other_conflicts_are_not_treated_as_prefix_drift() -> None:
    harness = error_from_response(_response({"detail": "stale Harness revision"}))
    quota = error_from_response(_response({"detail": "quota conflict"}))

    assert not is_prompt_cache_conflict(harness)
    assert not is_prompt_cache_conflict(quota)
    assert not is_prompt_cache_conflict(RuntimeError("cache prefix drift in tool output"))
    assert not is_prompt_cache_conflict(None)


def test_log_id_digest_is_short_deterministic_and_irreversible() -> None:
    digest = log_id_digest("req-sensitive-409")

    assert digest.startswith("sha256:")
    assert len(digest) == len("sha256:") + 12
    assert digest == log_id_digest("req-sensitive-409")
    assert "req-sensitive-409" not in digest
    assert log_id_digest("invalid id with spaces") == "-"


def test_stream_error_event_without_status_keeps_stable_code() -> None:
    error = error_from_event(
        {
            "type": "error",
            "error": "usage accounting unavailable",
            "code": "USAGE_ACCOUNTING_UNAVAILABLE",
        }
    )
    assert isinstance(error, BackendProxyHttpError)
    assert error.status == 503
    assert error.info.code == "USAGE_ACCOUNTING_UNAVAILABLE"
    payload = structured_error_payload(error)
    assert payload["code"] == "USAGE_ACCOUNTING_UNAVAILABLE"
    assert "settlement_event_uuid" not in payload
    assert classify_llm_error(error) is False


def test_settlement_event_uuid_survives_sse_and_http_boundaries() -> None:
    event_id = "e" * 32
    from_event = error_from_event(
        {
            "type": "error",
            "error": "usage accounting unavailable",
            "code": "USAGE_ACCOUNTING_UNAVAILABLE",
            "settlement_event_uuid": event_id,
        }
    )
    assert isinstance(from_event, BackendProxyHttpError)
    assert structured_error_payload(from_event)["settlement_event_uuid"] == event_id

    from_http = error_from_response(
        httpx.Response(
            503,
            json={
                "detail": {
                    "code": "USAGE_ACCOUNTING_UNAVAILABLE",
                    "message": "usage accounting unavailable",
                    "settlement_event_uuid": event_id,
                }
            },
            request=httpx.Request("POST", "http://dab.test/chat"),
        )
    )
    assert from_http.info.settlement_event_uuid == event_id

    # 非法 ID（含空格 / 超长）不透传，避免把任意上游文本带进桌面端。
    tainted = error_from_event(
        {
            "type": "error",
            "code": "USAGE_ACCOUNTING_UNAVAILABLE",
            "settlement_event_uuid": "not a safe id",
        }
    )
    assert isinstance(tainted, BackendProxyHttpError)
    assert "settlement_event_uuid" not in structured_error_payload(tainted)


def test_dab_retryable_and_upstream_metadata_survive_sse_boundary() -> None:
    error = error_from_event(
        {
            "type": "error",
            "code": "PROVIDER_RATE_LIMITED",
            "message": "busy",
            "retryable": True,
            "upstream_service": "model-hub",
            "upstream_http_status": 429,
            "upstream_trace_id": "trace-1",
            "upstream_request_id": "upstream-1",
            "request_id": "dab-1",
            "attempt_id": "attempt-1",
        }
    )

    assert isinstance(error, BackendProxyHttpError)
    assert classify_llm_error(error) is True
    assert structured_error_payload(error) == {
        "message": "Backend LLM HTTP 0: busy",
        "status": 0,
        "category": CATEGORY_INTERNAL,
        "detail": "busy",
        "request_id": "dab-1",
        "attempt_id": "attempt-1",
        "code": "PROVIDER_RATE_LIMITED",
        "retryable": True,
        "upstream_service": "model-hub",
        "upstream_http_status": 429,
        "upstream_trace_id": "trace-1",
        "upstream_request_id": "upstream-1",
    }


def test_upstream_error_only_exposes_whitelisted_numeric_and_code_fields() -> None:
    """修复清单 2026-09-10 第 4 项：`upstream_error` 只读显式白名单键。"""
    error = error_from_event(
        {
            "type": "error",
            "code": "CONTEXT_TIER_LIMIT_EXCEEDED",
            "message": "context too large",
            "retryable": False,
            "status_code": 400,
            "upstream_error": {
                "estimated_tokens": 214000,
                "context_window_tokens": "200000",
                "authorization": "x",
                "message": "raw provider text must not leak",
                "messages": [{"content": "private"}],
            },
        }
    )
    assert isinstance(error, BackendProxyHttpError)
    assert error.info.upstream_error == {"estimated_tokens": 214000, "context_window_tokens": 200000}
    payload = structured_error_payload(error)
    assert payload["upstream_error"] == {"estimated_tokens": 214000, "context_window_tokens": 200000}
    serialized = json.dumps(payload)
    assert "authorization" not in serialized
    assert "private" not in serialized
    assert "raw provider text" not in serialized


def test_upstream_error_violations_keep_only_message_index_and_are_bounded() -> None:
    error = error_from_event(
        {
            "type": "error",
            "code": "INVALID_TOOL_HISTORY",
            "message": "tool pairing broken",
            "retryable": False,
            "status_code": 400,
            "upstream_error": {
                "violation_count": 2,
                "violations": [
                    {"message_index": 7, "message": "orphan tool_result C:\\Users\\x"},
                    {"message_index": "9", "detail": "…"},
                    {"message": "no index -> dropped"},
                ],
            },
        }
    )
    assert isinstance(error, BackendProxyHttpError)
    assert error.info.upstream_error == {
        "violation_count": 2,
        "violations": [{"message_index": 7}, {"message_index": 9}],
    }

    flood = error_from_event(
        {
            "type": "error",
            "code": "INVALID_TOOL_HISTORY",
            "retryable": False,
            "upstream_error": {"violations": [{"message_index": i} for i in range(100)]},
        }
    )
    assert isinstance(flood, BackendProxyHttpError)
    assert flood.info.upstream_error is not None
    assert len(flood.info.upstream_error["violations"]) == 20


def test_upstream_error_original_error_code_survives_http_boundary_and_rejects_unsafe_values() -> None:
    from_http = error_from_response(
        _response(
            {
                "detail": {
                    "code": "IDEMPOTENCY_STREAM_NOT_REPLAYABLE",
                    "message": "replay refused",
                    "upstream_error": {"original_error_code": "PROVIDER_READ_TIMEOUT"},
                }
            }
        )
    )
    assert from_http.info.upstream_error == {"original_error_code": "PROVIDER_READ_TIMEOUT"}

    unsafe = error_from_event(
        {
            "type": "error",
            "code": "IDEMPOTENCY_STREAM_NOT_REPLAYABLE",
            "retryable": False,
            "upstream_error": {"original_error_code": "not a code / with spaces", "estimated_tokens": True},
        }
    )
    assert isinstance(unsafe, BackendProxyHttpError)
    assert unsafe.info.upstream_error is None
    assert "upstream_error" not in structured_error_payload(unsafe)

    plain = error_from_event({"type": "error", "code": "PROVIDER_RATE_LIMITED", "retryable": True})
    assert isinstance(plain, BackendProxyHttpError)
    assert "upstream_error" not in structured_error_payload(plain)


def test_dab_error_without_retryable_fails_closed_even_if_message_mentions_timeout() -> None:
    error = error_from_event(
        {
            "type": "error",
            "code": "PROVIDER_CALL_FAILED",
            "message": "timeout and HTTP 502",
        }
    )
    assert isinstance(error, BackendProxyHttpError)
    assert classify_llm_error(error) is False
