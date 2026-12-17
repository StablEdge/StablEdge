"""ZAI Chat Completions API HTTP 错误 → domain 错误码 / 异常映射。

ZAI 在 OpenAI Chat Completions 兼容入口上使用 ``{"error": {"code": "<digits>",
"message": "..."}}`` 错误体形态（智谱《错误码》文档错误响应示例：
``{"error":{"code":"1002","message":"..."}}``，``code`` 是字符串数字、``type``
字段未提供）。本模块在通用语义之外覆盖 ZAI 全量业务错误码：``1000-1004``、
``1110-1121``、``1210-1261``、``1301-1313``、``500``。

分类入口：
  * ``classify_http_error(status, body)`` → ``ErrorClassification`` —— 用于 HTTP 错误
  * ``classify_sse_error(data)`` → ``ErrorClassification`` —— 用于 200 后 SSE error 事件
  * ``classify_sse_error_payload(data)`` → ``(retryable, ErrorCodeEnum)`` —— 旧 tuple API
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
# 状态码分类（智谱《错误码》文档 HTTP 状态错误码全表）
# ---------------------------------------------------------------------------
# 401/403 列入 retryable 是 multi-key failover 设计决策（与 ``general_completions``
# / Qwen 一致）：一把无效 key 不应让整轮请求失败，上层 ``ApiKeySelector`` 会在
# ``RetryableProviderException`` 时切换下一个候选。
# 智谱《错误码》文档列出的 ZAI 专属状态码：
#   * 434 —— "暂无 API 权限，微调 API 及文件管理 API 为内测阶段"
#   * 435 —— "文件大小超过 100MB"
# 两者非主路径，仍按非重试归类。
# Cloudflare 520–527（前置 CDN 网关错误，如 524 源站超时）与 502/504 同类，可换 key 重试。
RETRYABLE_STATUS_CODES: frozenset[int] = (
    frozenset({401, 402, 403, 408, 409, 429, 500, 502, 503, 504}) | CLOUDFLARE_GATEWAY_STATUS_CODES
)
NON_RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({400, 404, 413, 422, 434, 435})

# HTTP 状态码 → ``ErrorCodeEnum`` 映射。
STATUS_TO_ERROR_CODE: dict[int, ErrorCodeEnum] = {
    400: ErrorCodeEnum.VALIDATION_ERROR,
    401: ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    402: ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
    403: ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    # P-012: a bare 404 is as often a wrong address as a missing model, so it is
    # never reported as MODEL_NOT_FOUND; an explicit model error in the body is.
    404: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    408: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    409: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    413: ErrorCodeEnum.VALIDATION_ERROR,
    422: ErrorCodeEnum.VALIDATION_ERROR,
    429: ErrorCodeEnum.PROVIDER_RATE_LIMITED,
    434: ErrorCodeEnum.PROVIDER_AUTH_FAILED,
    435: ErrorCodeEnum.VALIDATION_ERROR,
    500: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    502: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    503: ErrorCodeEnum.PROVIDER_CALL_FAILED,
    504: ErrorCodeEnum.PROVIDER_CALL_FAILED,
}


def is_retryable(status_code: int) -> bool:
    return status_code in RETRYABLE_STATUS_CODES


def map_error_code(status_code: int) -> ErrorCodeEnum:
    return STATUS_TO_ERROR_CODE.get(status_code, ErrorCodeEnum.PROVIDER_CALL_FAILED)


# ZAI 业务错误码 → ``(ErrorCodeEnum, retryable)`` 映射
# （智谱《错误码》文档业务错误码全表）。``code`` 在 ZAI 错误体中为
# 字符串形态（如 ``"1002"``），分类前会统一转为字符串再 lookup。
_AUTH = ErrorCodeEnum.PROVIDER_AUTH_FAILED
_KEY_BAD = ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE
_VAL = ErrorCodeEnum.VALIDATION_ERROR
_RATE = ErrorCodeEnum.PROVIDER_RATE_LIMITED
_NOT_FOUND = ErrorCodeEnum.MODEL_NOT_FOUND
_CALL_FAILED = ErrorCodeEnum.PROVIDER_CALL_FAILED

_ZAI_BIZ_CODE_MAP: dict[str, tuple[ErrorCodeEnum, bool]] = {
    # 基础错误
    "500": (_CALL_FAILED, True),
    # 身份验证错误（1000-1004 / 1100）
    "1000": (_AUTH, False),
    "1001": (_AUTH, False),
    "1002": (_AUTH, False),
    "1003": (_AUTH, True),  # token 过期 — 可让上层换 key 重试
    "1004": (_AUTH, False),
    "1100": (_CALL_FAILED, True),
    # 账户错误（1110-1121）：欠费 / 锁定按 key 不可用归类，让 failover 切换
    "1110": (_KEY_BAD, True),
    "1111": (_KEY_BAD, False),
    "1112": (_KEY_BAD, False),
    "1113": (_KEY_BAD, True),
    "1120": (_CALL_FAILED, True),
    "1121": (_KEY_BAD, False),
    # API 调用错误（1200 / 1210-1234 / 1261）
    "1200": (_CALL_FAILED, True),
    "1210": (_VAL, False),
    "1211": (_NOT_FOUND, False),
    "1212": (_VAL, False),
    "1213": (_VAL, False),
    "1214": (_VAL, False),
    "1215": (_VAL, False),
    "1220": (_AUTH, False),
    "1221": (_NOT_FOUND, False),
    "1222": (_NOT_FOUND, False),
    "1230": (_CALL_FAILED, True),
    "1231": (_CALL_FAILED, False),
    "1234": (_CALL_FAILED, True),
    "1261": (_VAL, False),
    # API 策略阻止错误（1300 + 1301-1313）
    "1300": (_CALL_FAILED, False),
    "1301": (_VAL, False),  # 内容安全
    "1302": (_RATE, True),  # 并发过高
    "1303": (_RATE, True),  # 频率过高
    "1304": (_RATE, False),  # 当日限额
    "1305": (_RATE, True),  # 流量限制
    "1308": (_RATE, False),  # 周期使用上限
    "1309": (_KEY_BAD, False),  # 套餐过期
    "1310": (_RATE, False),  # 周/月使用上限
    "1311": (_KEY_BAD, False),  # 模型权限缺失
    "1312": (_RATE, True),  # 模型访问量过大
    "1313": (_RATE, False),  # 公平使用策略限制
}


@dataclass(slots=True, frozen=True)
class ErrorClassification:
    """结构化的错误分类结果。"""

    code: ErrorCodeEnum
    retryable: bool
    error_type: str | None
    message: str | None
    request_id: str | None


def _safe_status_int(value: Any) -> int:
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

    智谱《错误码》文档错误体仅包含 ``error.code`` / ``error.message``，
    无 ``type`` 字段；本仓库统一把 ``error.code`` 复制到 ``error_type`` 字段
    便于诊断（与 OpenAI / Qwen 等格式对齐，让上层日志一致）。
    """
    if not isinstance(body, dict):
        return None, None, None
    inner = body.get("error") if isinstance(body.get("error"), dict) else body
    if not isinstance(inner, dict):
        return None, None, None
    error_type: str | None = None
    message: str | None = None
    raw_type = inner.get("type")
    raw_code = inner.get("code")
    raw_message = inner.get("message")
    if isinstance(raw_type, str) and raw_type:
        error_type = raw_type
    elif raw_code is not None:
        # ZAI 的 ``code`` 是字符串数字；当无独立 ``type`` 时回退用 ``code``
        # 作为诊断 type，便于 Grafana / 日志统计。
        error_type = f"zai_code_{str(raw_code).strip()}"
    if isinstance(raw_message, str) and raw_message:
        message = raw_message
    request_id_raw = body.get("request_id") or body.get("id")
    request_id = str(request_id_raw) if isinstance(request_id_raw, str) and request_id_raw else None
    return error_type, message, request_id


def _classify_by_zai_biz_code(
    inner: dict[str, Any],
    error_type: str | None,
    message: str | None,
    request_id: str | None,
) -> ErrorClassification | None:
    """根据 ZAI 业务错误码精确分类（智谱《错误码》文档业务错误码表）。

    未命中返回 ``None``，由调用方继续走 HTTP fallback。
    """
    raw_code = inner.get("code")
    if raw_code is None:
        return None
    code_str = str(raw_code).strip()
    if not code_str:
        return None
    classified = _ZAI_BIZ_CODE_MAP.get(code_str)
    if classified is None:
        return None
    err_code, retryable = classified
    return ErrorClassification(
        code=err_code,
        retryable=retryable,
        error_type=error_type,
        message=message,
        request_id=request_id,
    )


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
    """结合 HTTP status 与 body ``error.code`` 给出最终分类。

    优先级：
      1. body ``error.code`` 命中 ZAI 业务错误码 → 精确码 + 业务规则定义的 retryable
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
        classified = _classify_by_zai_biz_code(inner, error_type, message, request_id)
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
         → HTTP 状态码语义（``is_retryable`` + ``map_error_code``）。
      2. inner ``error.code`` 命中 ZAI 业务错误码 → 精确码
      3. fallback：保守 retryable + ``PROVIDER_CALL_FAILED``，避免吞掉网关瞬时故障

    注：智谱《错误码》文档行尾备注 "使用流式（SSE）调用时，如果 API 在
    推理过程中异常终止，不会返回上述错误码，而是在响应体的 finish_reason
    参数中返回异常原因"——意味着 SSE error event 主要在 4xx 早期 / 网关代理
    路径上出现。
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
    classified = _classify_by_zai_biz_code(inner, error_type, message, request_id)
    if classified is not None:
        return classified
    return fallback


def classify_sse_error_payload(
    error_payload: dict[str, Any] | None,
) -> tuple[bool, ErrorCodeEnum]:
    """兼容旧 tuple API：等价于 ``classify_sse_error(...).retryable / .code``。"""
    classification = classify_sse_error(error_payload)
    return classification.retryable, classification.code


def parse_error_body(
    body: bytes | str | None,
    *,
    status_code: int | None = None,
    content_type: str | None = None,
    log_context: UpstreamErrorLogContext | None = None,
) -> dict[str, Any]:
    """解析 ZAI Chat Completions 错误 JSON 体，返回结构化诊断信息。

    ZAI 错误响应形如 ``{"error": {"code": "<digits>", "message": "..."}}``
    （智谱《错误码》文档错误响应示例）；解析失败时返回 ``{"raw_text": ...}``，
    保留原始片段方便排查。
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
