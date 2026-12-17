"""Moonshot Chat Completions HTTP 错误 → domain 错误码 / 异常映射。

Moonshot 与 OpenAI 共用 ``{"error": {"type":..., "message":...}}`` 错误体形态
（参考 Moonshot《Errors》文档），但 ``error.type`` 集合是 Moonshot 专属：

  * 400: ``content_filter`` / ``invalid_request_error``
  * 401: ``invalid_authentication_error`` / ``incorrect_api_key_error``
  * 403: ``permission_denied_error``
  * 404: ``resource_not_found_error``
  * 429: ``engine_overloaded_error`` / ``rate_limit_reached_error``（retryable）/
         ``exceeded_current_quota_error``（key 额度耗尽）
  * 500: ``server_error`` / ``unexpected_output``

分类入口与 ``general_completions`` 同形：
  * ``classify_http_error(status, body)`` → ``ErrorClassification``
  * ``classify_sse_error(data)`` → ``ErrorClassification``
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
# 状态码分类
# ---------------------------------------------------------------------------
# 401/403 列入 retryable：multi-key failover 设计决策；403 在 Moonshot 多为
# permission_denied_error（API 未开放），保留 retryable 让 ApiKeySelector
# 切换到下一个候选 key（不同 plan 可能权限差异）。
# Cloudflare 520–527（前置 CDN 网关错误，如 524 源站超时）与 502/504 同类，可换 key 重试。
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
    # never reported as MODEL_NOT_FOUND; resource_not_found_error in the body is.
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


def is_retryable(status_code: int) -> bool:
    """判断该 HTTP 状态码是否应触发 credential failover 重试。"""
    return status_code in RETRYABLE_STATUS_CODES


def map_error_code(status_code: int) -> ErrorCodeEnum:
    """将 HTTP 状态码映射为 domain 错误码。未登记的状态码统一归到 ``PROVIDER_CALL_FAILED``。"""
    return STATUS_TO_ERROR_CODE.get(status_code, ErrorCodeEnum.PROVIDER_CALL_FAILED)


# Moonshot ``error.type`` → ``ErrorCodeEnum`` 映射（Moonshot《Errors》文档完整列表）。
_NON_RETRYABLE_VAL = ErrorCodeEnum.VALIDATION_ERROR
_MOONSHOT_NON_RETRYABLE_TYPE_TO_CODE: dict[str, ErrorCodeEnum] = {
    # 400
    "content_filter": _NON_RETRYABLE_VAL,
    "invalid_request_error": _NON_RETRYABLE_VAL,
    # 401
    "invalid_authentication_error": ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    "incorrect_api_key_error": ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    # 403
    "permission_denied_error": ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    # 404
    "resource_not_found_error": ErrorCodeEnum.MODEL_NOT_FOUND,
}
_MOONSHOT_RETRYABLE_TYPES: frozenset[str] = frozenset(
    {
        "engine_overloaded_error",
        "rate_limit_reached_error",
        "server_error",
        "unexpected_output",
    }
)
# ``exceeded_current_quota_error`` → key 不可用，标记为 retryable（让上层
# ApiKeySelector 切换到下一个候选 key）。
_MOONSHOT_KEY_UNAVAILABLE_TYPES: frozenset[str] = frozenset({"exceeded_current_quota_error"})


@dataclass(slots=True, frozen=True)
class ErrorClassification:
    """结构化的错误分类结果（与 ``general_completions`` 同形）。"""

    code: ErrorCodeEnum
    retryable: bool
    error_type: str | None
    message: str | None
    request_id: str | None


def _safe_status_int(value: Any) -> int:
    """支持 ``int`` 与十进制字符串两种形态的状态码解析。"""
    if isinstance(value, bool):
        return 0
    if isinstance(value, int):
        return value if value > 0 else 0
    if isinstance(value, str) and value.strip().isdigit():
        num = int(value.strip())
        return num if num > 0 else 0
    return 0


def _extract_error_meta(
    body: dict[str, Any] | None,
) -> tuple[str | None, str | None, str | None]:
    """从错误 body / SSE error data 中提取 ``(error_type, message, request_id)``。"""
    if not isinstance(body, dict):
        return None, None, None
    inner = body.get("error") if isinstance(body.get("error"), dict) else body
    if not isinstance(inner, dict):
        return None, None, None
    error_type: str | None = None
    message: str | None = None
    raw_type = inner.get("type")
    raw_message = inner.get("message")
    if isinstance(raw_type, str) and raw_type:
        error_type = raw_type
    if isinstance(raw_message, str) and raw_message:
        message = raw_message
    request_id_raw = body.get("request_id")
    request_id = str(request_id_raw) if isinstance(request_id_raw, str) and request_id_raw else None
    return error_type, message, request_id


def _classify_by_moonshot_type(
    inner: dict[str, Any],
    error_type: str | None,
    message: str | None,
    request_id: str | None,
) -> ErrorClassification | None:
    """已知 Moonshot ``error.type`` → 精确 ``ErrorClassification``。

    未命中返回 ``None``，由调用方继续走 fallback。
    """
    err_type_lower = str(inner.get("type") or "").strip().lower()
    if not err_type_lower:
        return None
    if err_type_lower in _MOONSHOT_NON_RETRYABLE_TYPE_TO_CODE:
        return ErrorClassification(
            code=_MOONSHOT_NON_RETRYABLE_TYPE_TO_CODE[err_type_lower],
            retryable=False,
            error_type=error_type,
            message=message,
            request_id=request_id,
        )
    if err_type_lower in _MOONSHOT_KEY_UNAVAILABLE_TYPES:
        return ErrorClassification(
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            retryable=True,
            error_type=error_type,
            message=message,
            request_id=request_id,
        )
    if err_type_lower in _MOONSHOT_RETRYABLE_TYPES:
        code = (
            ErrorCodeEnum.PROVIDER_RATE_LIMITED
            if err_type_lower in {"engine_overloaded_error", "rate_limit_reached_error"}
            else ErrorCodeEnum.PROVIDER_CALL_FAILED
        )
        return ErrorClassification(
            code=code,
            retryable=True,
            error_type=error_type,
            message=message,
            request_id=request_id,
        )
    return None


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

    优先级：
      1. body ``error.type`` 命中 Moonshot 已知集合 → 精确 ``ErrorClassification``
      2. 否则按 HTTP 状态码默认 ``retryable`` + ``ErrorCodeEnum``
    """
    error_type, message, request_id = _extract_error_meta(body)
    if is_quota_exhausted_payload(body, status_code=status_code):
        return _quota_exhausted_classification(error_type, message, request_id)
    inner = (
        body.get("error")
        if isinstance(body, dict) and isinstance(body.get("error"), dict)
        else body
    )
    if isinstance(inner, dict):
        classified = _classify_by_moonshot_type(inner, error_type, message, request_id)
        if classified is not None:
            return classified
    return ErrorClassification(
        code=map_error_code(status_code),
        retryable=is_retryable(status_code),
        error_type=error_type,
        message=message,
        request_id=request_id,
    )


def classify_sse_error(data: dict[str, Any] | None) -> ErrorClassification:
    """200 后 SSE ``event: error`` 的分类。

    优先级：
      1. inner ``status_code`` / ``http_status`` / ``status`` 整数（或十进制字符串）
         → HTTP 状态码语义
      2. inner ``error.type`` 命中 Moonshot 已知集合 → 精确 ``ErrorClassification``
      3. fallback：保守 retryable + ``PROVIDER_CALL_FAILED``
    """
    error_type, message, request_id = _extract_error_meta(data)
    if is_quota_exhausted_payload(data):
        return _quota_exhausted_classification(error_type, message, request_id)
    fallback = ErrorClassification(
        code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
        retryable=True,
        error_type=error_type,
        message=message,
        request_id=request_id,
    )
    if not isinstance(data, dict):
        return fallback
    inner = data.get("error") if "error" in data else data
    if not isinstance(inner, dict):
        return fallback
    for status_key in ("status_code", "http_status", "status"):
        status_int = _safe_status_int(inner.get(status_key))
        if status_int > 0:
            return ErrorClassification(
                code=map_error_code(status_int),
                retryable=is_retryable(status_int),
                error_type=error_type,
                message=message,
                request_id=request_id,
            )
    classified = _classify_by_moonshot_type(inner, error_type, message, request_id)
    if classified is not None:
        return classified
    return fallback


def parse_error_body(
    body: bytes | str | None,
    *,
    status_code: int | None = None,
    content_type: str | None = None,
    log_context: UpstreamErrorLogContext | None = None,
) -> dict[str, Any]:
    """解析 Moonshot 错误 JSON 体，返回结构化诊断信息。

    Moonshot 错误响应形如 ``{"error": {"message", "type"}}``；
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
