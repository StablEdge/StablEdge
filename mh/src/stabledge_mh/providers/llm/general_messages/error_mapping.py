"""Anthropic Messages API HTTP / SSE 错误 → domain 错误码 / 异常映射。

分类策略（与官方文档 Anthropic《Errors》文档对齐）：
  * HTTP status 决定基础 retryable / non-retryable 与默认 ``ErrorCodeEnum``
  * body 中 ``error.type`` 进一步细分，覆盖 HTTP status 的语义模糊（典型场景：
    上游网关返回 200 + ``event: error``，或 5xx 返回 ``overloaded_error``）

具体 provider 复制后只需要重写 ``parse_error_body`` 即可对接其私有错误格式，
其他逻辑可直接复用。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.providers.llm.gateway_status_codes import CLOUDFLARE_GATEWAY_STATUS_CODES
from stabledge_mh.providers.llm.upstream_error_text import (
    UpstreamErrorLogContext,
    build_raw_text_error_info,
    scrub_html_in_error_payload,
)
from stabledge_mh.providers.llm.upstream_quota_policy import (
    is_quota_exhausted_payload,
)

# ---------------------------------------------------------------------------
# 官方 ``error.type`` 字面量（详见 Anthropic《Errors》文档与 Anthropic《Create a Message》文档）
# ---------------------------------------------------------------------------
ERROR_TYPE_INVALID_REQUEST = "invalid_request_error"
ERROR_TYPE_AUTHENTICATION = "authentication_error"
ERROR_TYPE_PERMISSION = "permission_error"
ERROR_TYPE_NOT_FOUND = "not_found_error"
ERROR_TYPE_REQUEST_TOO_LARGE = "request_too_large"
ERROR_TYPE_RATE_LIMIT = "rate_limit_error"
ERROR_TYPE_BILLING = "billing_error"
ERROR_TYPE_API = "api_error"
ERROR_TYPE_OVERLOADED = "overloaded_error"
ERROR_TYPE_TIMEOUT = "timeout_error"

# ``error.type`` → (ErrorCodeEnum, retryable) 映射。覆盖了官方所有当前已发布的错误码。
ERROR_TYPE_TO_CLASSIFICATION: dict[str, tuple[ErrorCodeEnum, bool]] = {
    ERROR_TYPE_INVALID_REQUEST: (ErrorCodeEnum.VALIDATION_ERROR, False),
    ERROR_TYPE_AUTHENTICATION: (ErrorCodeEnum.PROVIDER_AUTH_FAILED, True),
    ERROR_TYPE_PERMISSION: (ErrorCodeEnum.PROVIDER_AUTH_FAILED, True),
    # not_found_error covers any missing resource, the path included (P-012).
    ERROR_TYPE_NOT_FOUND: (ErrorCodeEnum.PROVIDER_CALL_FAILED, False),
    ERROR_TYPE_REQUEST_TOO_LARGE: (ErrorCodeEnum.VALIDATION_ERROR, False),
    ERROR_TYPE_RATE_LIMIT: (ErrorCodeEnum.PROVIDER_RATE_LIMITED, True),
    ERROR_TYPE_BILLING: (ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE, True),
    ERROR_TYPE_API: (ErrorCodeEnum.PROVIDER_CALL_FAILED, True),
    ERROR_TYPE_OVERLOADED: (ErrorCodeEnum.PROVIDER_CALL_FAILED, True),
    ERROR_TYPE_TIMEOUT: (ErrorCodeEnum.PROVIDER_CALL_FAILED, True),
}

# ---------------------------------------------------------------------------
# HTTP 状态码分类（用于 body 未提供 error.type / 网关裸 5xx 等情况）
# ---------------------------------------------------------------------------
# 凭据失败（401/403）放入可重试集合，便于 credential failover 在同 provider 不同 key
# 之间切换；504 / 529 视为上游瞬时压力，可重试。
# Cloudflare 520–527（前置 CDN 网关错误，如 524 源站超时）与 502/504 同类，可换 key 重试。
RETRYABLE_STATUS_CODES: frozenset[int] = (
    frozenset({401, 402, 403, 408, 409, 429, 500, 502, 503, 504, 529})
    | CLOUDFLARE_GATEWAY_STATUS_CODES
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
    529: ErrorCodeEnum.PROVIDER_CALL_FAILED,
}


@dataclass(slots=True, frozen=True)
class ErrorClassification:
    """结构化的错误分类结果。"""

    code: ErrorCodeEnum
    retryable: bool
    error_type: str | None
    message: str | None
    request_id: str | None


def is_retryable(status_code: int) -> bool:
    """判断该 HTTP 状态码是否应触发 credential failover 重试。"""
    return status_code in RETRYABLE_STATUS_CODES


def map_error_code(status_code: int) -> ErrorCodeEnum:
    """将 HTTP 状态码映射为 domain 错误码（未登记的统一归为 ``PROVIDER_CALL_FAILED``）。"""
    return STATUS_TO_ERROR_CODE.get(status_code, ErrorCodeEnum.PROVIDER_CALL_FAILED)


def _quota_exhausted_classification(
    error_type: str | None, message: str | None, request_id: str | None
) -> ErrorClassification:
    """Upstream quota / balance exhausted (generic policy, checked before everything).

    ``retryable=True`` keeps credential failover moving to the next key; the
    application layer turns the exhausted-candidates exit into 503 / non-retryable.
    """
    return ErrorClassification(
        code=ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED,
        retryable=True,
        error_type=error_type,
        message=message,
        request_id=request_id,
    )


def classify_http_error(status_code: int, body: dict[str, Any] | None) -> ErrorClassification:
    """结合 HTTP status 与 body ``error.type`` 给出最终分类。

    body 的 ``error.type`` 拥有更高优先级；找不到时回落到 HTTP 状态码默认值。
    """
    error_type, message, request_id = _extract_error_meta(body)
    if is_quota_exhausted_payload(body, status_code=status_code):
        return _quota_exhausted_classification(error_type, message, request_id)
    if error_type and error_type in ERROR_TYPE_TO_CLASSIFICATION:
        code, retryable = ERROR_TYPE_TO_CLASSIFICATION[error_type]
        return ErrorClassification(code, retryable, error_type, message, request_id)
    return ErrorClassification(
        code=map_error_code(status_code),
        retryable=is_retryable(status_code),
        error_type=error_type,
        message=message,
        request_id=request_id,
    )


def classify_sse_error(data: dict[str, Any] | None) -> ErrorClassification:
    """200 后 SSE ``event: error`` 的分类。

    未识别 ``error.type`` 时保守归为 retryable，避免吞掉网关瞬时错误；
    已识别的 ``invalid_request_error`` / ``authentication_error`` 等会被准确标记为
    non-retryable，防止 credential failover 无意义重试用户请求级错误。
    """
    error_type, message, request_id = _extract_error_meta(data)
    if is_quota_exhausted_payload(data):
        return _quota_exhausted_classification(error_type, message, request_id)
    if error_type and error_type in ERROR_TYPE_TO_CLASSIFICATION:
        code, retryable = ERROR_TYPE_TO_CLASSIFICATION[error_type]
        return ErrorClassification(code, retryable, error_type, message, request_id)
    return ErrorClassification(
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        retryable=True,
        error_type=error_type,
        message=message,
        request_id=request_id,
    )


def parse_error_body(
    body: bytes | str | None,
    *,
    status_code: int | None = None,
    content_type: str | None = None,
    log_context: UpstreamErrorLogContext | None = None,
) -> dict[str, Any]:
    """解析 Anthropic 错误 JSON 体，返回结构化诊断信息。

    Anthropic 错误响应形如::

        {
          "type": "error",
          "error": {"type": "invalid_request_error", "message": "..."},
          "request_id": "req_xxx"
        }

    解析失败时返回 ``{"raw_text": ...}``，保留原始片段方便排查。
    """
    if body is None:
        return {}
    if isinstance(body, bytes):
        try:
            body = body.decode("utf-8", errors="replace")
        except Exception:
            return {"raw_text": ""}
    text = body.strip()
    if not text:
        return {}
    try:
        parsed = json.loads(text)
    except (json.JSONDecodeError, ValueError):
        parsed = None

    if not isinstance(parsed, dict):
        # 非 JSON：HTML 错误页收敛为短文案、纯文本截断到 500 字符，原文只进日志。
        return build_raw_text_error_info(
            text, status_code=status_code, content_type=content_type, log_context=log_context
        )

    # 中继把 CDN 错误页塞进 JSON（如 error.message）时同样收敛为短文案。
    scrubbed = scrub_html_in_error_payload(parsed, status_code=status_code, log_context=log_context)
    return scrubbed if scrubbed is not None else parsed


def _extract_error_meta(
    body: dict[str, Any] | None,
) -> tuple[str | None, str | None, str | None]:
    """从错误 body / SSE error data 中提取 ``(error_type, message, request_id)``。"""
    if not isinstance(body, dict):
        return None, None, None
    inner = body.get("error")
    error_type: str | None = None
    message: str | None = None
    if isinstance(inner, dict):
        raw_type = inner.get("type")
        raw_message = inner.get("message")
        if isinstance(raw_type, str) and raw_type:
            error_type = raw_type
        if isinstance(raw_message, str) and raw_message:
            message = raw_message
    request_id_raw = body.get("request_id")
    request_id = str(request_id_raw) if isinstance(request_id_raw, str) and request_id_raw else None
    return error_type, message, request_id
