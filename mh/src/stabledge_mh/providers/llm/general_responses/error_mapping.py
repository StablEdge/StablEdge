"""OpenAI Responses API HTTP / SSE 错误 → domain 错误码 / 异常映射。

参考：
  * ``app/providers/llm/general_responses/docs/`` 错误返回示例（OpenAI 标准错误体）
  * 生产 ``app/providers/llm/openai/responses_adapter.py``（旧实现做参考，无运行时依赖）

OpenAI 错误体形如::

    {
      "error": {
        "message": "...",
        "type": "invalid_request_error",
        "param": null,
        "code": "..."
      }
    }

分类策略（与 ``general_messages.error_mapping`` 同形、与 ``general_completions.error_mapping``
同协议族）：

  * HTTP status 决定基础 retryable / non-retryable 与默认 ``ErrorCodeEnum``
  * body / SSE inner 的 ``error.type`` / ``error.code`` 命中已知非重试集合时
    覆盖 HTTP 默认（典型场景：5xx 网关包了一层但 inner 实际是 ``invalid_request_error``）
  * SSE event 内嵌的 ``status_code`` / ``http_status`` / ``status`` 整数字段优先于
    type/code 解析（网关常把 HTTP 状态码塞回 SSE 字段；多字段按优先级逐个解析，
    避免无效字符串 shadow 后续有效字段）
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
# 可重试集合包含两类：
#   * 上游瞬时错误（5xx / 429）
#   * 凭据失败但其他 key 可能成功（401 / 402 / 403）—— 与 general_messages /
#     general_completions 行为对齐，便于 credential failover 在同 provider
#     不同 key 之间切换。Vendor 若不支持 key 轮换，可在复制 provider 后从
#     本集合移除 401/403。
# Cloudflare 520–527（前置 CDN 网关错误，如 524 源站超时）与 502/504 同类，可换 key 重试。
RETRYABLE_STATUS_CODES: frozenset[int] = (
    frozenset({401, 402, 403, 408, 409, 429, 500, 502, 503, 504}) | CLOUDFLARE_GATEWAY_STATUS_CODES
)

NON_RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({400, 404, 413, 422})

# HTTP 状态码 → ``ErrorCodeEnum`` 映射。只保留 ``ErrorCodeEnum`` 中实际存在的成员。
STATUS_TO_ERROR_CODE: dict[int, ErrorCodeEnum] = {
    400: ErrorCodeEnum.VALIDATION_ERROR,
    401: ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    402: ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
    403: ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    # P-012: a bare 404 is as often a wrong address as a missing model, so it is
    # never reported as MODEL_NOT_FOUND; an explicit model_not_found in the body is.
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

# ---------------------------------------------------------------------------
# OpenAI / Azure ``error.type`` / ``error.code`` 已知非重试集合
# ---------------------------------------------------------------------------
# 与 ``general_completions/error_mapping.py`` 保持同构（两者共用 OpenAI 错误协议族）；
# vendor 复制本目录后可按需扩展。让 HTTP 错误体 / SSE 错误事件能投影到与 HTTP
# 状态码对称的统一诊断码。
_VAL = ErrorCodeEnum.VALIDATION_ERROR
_SSE_ERROR_TYPE_TO_CODE: dict[str, ErrorCodeEnum] = {
    "invalid_request_error": _VAL,
    "invalid_api_request": _VAL,
    "context_length_exceeded": _VAL,
    "unsupported_parameter": _VAL,
    "validation_error": _VAL,
    "content_policy_violation": _VAL,
    "model_not_found": ErrorCodeEnum.MODEL_NOT_FOUND,
    "billing_hard_limit_reached": ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
}
_SSE_ERROR_CODE_TO_CODE: dict[str, ErrorCodeEnum] = {
    "invalid_request_error": _VAL,
    "context_length_exceeded": _VAL,
    "unsupported_parameter": _VAL,
    "unsupported_value": _VAL,
    "content_filter": _VAL,
    "content_policy_violation": _VAL,
    "model_not_found": ErrorCodeEnum.MODEL_NOT_FOUND,
}


@dataclass(slots=True, frozen=True)
class ErrorClassification:
    """结构化的错误分类结果（与 ``general_messages.error_mapping.ErrorClassification`` 同形）。"""

    code: ErrorCodeEnum
    retryable: bool
    error_type: str | None
    message: str | None
    request_id: str | None


def is_retryable(status_code: int) -> bool:
    """判断该 HTTP 状态码是否应触发 credential failover 重试。"""
    return status_code in RETRYABLE_STATUS_CODES


def map_error_code(status_code: int) -> ErrorCodeEnum:
    """将 HTTP 状态码映射为 domain 错误码。

    未登记的状态码统一归到 ``PROVIDER_CALL_FAILED``。
    """
    return STATUS_TO_ERROR_CODE.get(status_code, ErrorCodeEnum.PROVIDER_CALL_FAILED)


def _safe_status_int(value: Any) -> int:
    """支持 ``int`` 与十进制字符串两种形态的状态码解析。

    兼容部分网关代理把 ``status`` 序列化为 ``"400"`` / ``"429"`` 字符串的场景，
    避免分类逻辑因类型差异静默走默认 retryable 分支。``bool`` 是 ``int`` 子类
    但语义上不是状态码，必须排除。
    """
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
    """从错误 body / SSE error data 中提取 ``(error_type, message, request_id)``。

    OpenAI 标准错误体的 ``error`` 在顶层 ``"error"`` 键下；SSE error 事件既可能
    是同形（``{"error": {...}}``），也可能是裸内层（``{"type": ..., ...}``）。
    ``request_id`` 在 OpenAI 协议中 *不* 出现在 body，仅在 HTTP header
    ``x-request-id`` 中，但本字段保留以与其他基准 provider 的 ``ErrorClassification``
    同形，便于后续 metadata_enrichment 注入。
    """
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


def _classify_by_type_code(
    inner: dict[str, Any],
    error_type: str | None,
    message: str | None,
    request_id: str | None,
) -> ErrorClassification | None:
    """已知 ``error.type`` / ``error.code`` → 非重试 ``ErrorClassification``。

    未命中返回 ``None``，由调用方继续走 fallback。
    """
    err_type_lower = str(inner.get("type") or "").strip().lower()
    if err_type_lower and err_type_lower in _SSE_ERROR_TYPE_TO_CODE:
        return ErrorClassification(
            code=_SSE_ERROR_TYPE_TO_CODE[err_type_lower],
            retryable=False,
            error_type=error_type,
            message=message,
            request_id=request_id,
        )
    err_code_lower = str(inner.get("code") or "").strip().lower()
    if err_code_lower and err_code_lower in _SSE_ERROR_CODE_TO_CODE:
        return ErrorClassification(
            code=_SSE_ERROR_CODE_TO_CODE[err_code_lower],
            retryable=False,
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
    """结合 HTTP status 与 body ``error.type`` / ``error.code`` 给出最终分类。

    优先级：
      1. body ``error.type`` / ``error.code`` 命中已知非重试集合 → 直接非重试 + 精确码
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
        classified = _classify_by_type_code(inner, error_type, message, request_id)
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
    """200 后 SSE ``event: error`` / ``response.failed`` 的分类。

    优先级：
      1. inner ``status_code`` / ``http_status`` / ``status`` 整数（或十进制字符串）
         → HTTP 状态码语义（``is_retryable`` + ``map_error_code``）。多字段按 key 顺序
         逐个解析，避免无效字符串 shadow 后续有效字段。
      2. inner ``error.type`` / ``error.code`` 命中已知非重试集合 → 非重试 + 精确码
      3. fallback：保守 retryable + ``PROVIDER_CALL_FAILED``，避免吞掉网关瞬时故障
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
    # 按 key 顺序逐个尝试，拿第一个解析为正整数的状态码。避免用 ``or`` 合并：
    # 若 ``status_code="n/a"`` 是 truthy 字符串，会遮蔽后面的 ``http_status="400"``。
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
    classified = _classify_by_type_code(inner, error_type, message, request_id)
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
    """解析 OpenAI Responses 错误 JSON 体，返回结构化诊断信息。

    OpenAI 错误响应形如::

        {
          "error": {
            "message": "...",
            "type": "invalid_request_error",
            "param": null,
            "code": "..."
          }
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
