"""MiniMax Chat Completions HTTP 错误 → domain 错误码 / 异常映射。

MiniMax 错误体形态与 OpenAI 一致（``{"error": {"message":..., ...}}``）。
分类入口：
  * ``classify_http_error(status, body)`` → ``ErrorClassification``
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.providers.llm.gateway_status_codes import CLOUDFLARE_GATEWAY_STATUS_CODES
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    sanitize_upstream_error_text,
    scrub_html_in_error_payload,
)
from stabledge_mh.providers.llm.upstream_quota_policy import (
    is_quota_exhausted_payload,
)

# Cloudflare 520–527（如 524 回源超时）与 502/504 同属网关层瞬时故障，可换 key 重试。
RETRYABLE_STATUS_CODES: frozenset[int] = (
    frozenset({401, 402, 403, 408, 409, 429, 500, 502, 503, 504}) | CLOUDFLARE_GATEWAY_STATUS_CODES
)
NON_RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({400, 404, 413, 422})

STATUS_TO_ERROR_CODE: dict[int, ErrorCodeEnum] = {
    400: ErrorCodeEnum.VALIDATION_ERROR,
    401: ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    402: ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
    403: ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    # P-012: a bare 404 is as often a wrong address as a missing model, so it is
    # never reported as MODEL_NOT_FOUND.
    404: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    408: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    409: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    413: ErrorCodeEnum.VALIDATION_ERROR,
    422: ErrorCodeEnum.VALIDATION_ERROR,
    429: ErrorCodeEnum.PROVIDER_RATE_LIMITED,
    500: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    502: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    503: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    504: ErrorCodeEnum.PROVIDER_CALL_FAILED,
}


@dataclass(slots=True)
class ErrorClassification:
    """Structured error classification for provider HTTP errors."""

    retryable: bool
    code: ErrorCodeEnum
    error_type: str | None
    message: str | None


def classify_http_error(
    status_code: int,
    error_body: dict[str, Any] | None,
) -> ErrorClassification:
    """Classify an HTTP error response into domain error semantics."""
    retryable = status_code in RETRYABLE_STATUS_CODES
    code = STATUS_TO_ERROR_CODE.get(status_code, ErrorCodeEnum.PROVIDER_CALL_FAILED)
    error_type = None
    message = None
    if error_body is not None:
        err = error_body.get("error")
        if isinstance(err, dict):
            error_type = str(err.get("type") or "") or None
            message = str(err.get("message") or "") or None
    if is_quota_exhausted_payload(error_body, status_code=status_code):
        # Generic quota / balance exhausted policy wins over the status table;
        # retryable so credential failover moves on to the next key.
        return ErrorClassification(
            retryable=True,
            code=ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED,
            error_type=error_type,
            message=message,
        )
    return ErrorClassification(
        retryable=retryable,
        code=code,
        error_type=error_type,
        message=message,
    )


def parse_error_body(
    body_bytes: bytes,
    *,
    status_code: int | None = None,
    content_type: str | None = None,
    log_context: UpstreamErrorLogContext | None = None,
) -> dict[str, Any] | None:
    """Parse provider error response body as JSON.

    Non-JSON bodies still yield ``None`` (MiniMax adapters never splice raw text
    into messages); HTML / oversized originals are written to the diagnostic
    log. HTML strings embedded in a JSON payload are summarised so they cannot
    reach ``message`` / ``upstream_error``.
    """
    if not body_bytes:
        return None
    text = body_bytes.decode("utf-8", errors="replace")
    try:
        parsed = json.loads(text)
    except (json.JSONDecodeError, UnicodeDecodeError):
        # 仅为记录原文日志（HTML / 超长）；返回值保持 ``None``。
        sanitize_upstream_error_text(
            text,
            status_code=status_code,
            content_type=content_type,
            log_context=log_context,
        )
        return None
    if not isinstance(parsed, dict):
        return None
    return scrub_html_in_error_payload(
        parsed, status_code=status_code, log_context=log_context, source="http_body_json"
    )
