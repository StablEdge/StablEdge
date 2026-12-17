"""网关把上游"上下文超长"压成参数错误码时的桌面端兜底识别（0.4.4 临时方案）。

10-29 联调 J-5：上游 400 ``context_length_exceeded`` 经网关后变成 ``VALIDATION_ERROR``，
桌面端因此按参数错误处理——不切窗口更大的模型、前端只显示通用错误条。网关修复排期前，
在错误信封解析处（``errors.error_from_response`` / ``error_from_event``）把这类错误改判为
统一超长码 ``CONTEXT_OVERFLOW_WIRE_CODE``，下游的兜底切换、重试裁决与前端文案都按原生
超长码走，不各自再写一套。

判定必须同时满足（保守，宁可漏判也不把普通参数错误当超长）：

1. 码属于 ``CONTEXT_OVERFLOW_MASKING_CODES``，或没有码但 HTTP 状态是参数错误（400 / 422）；
2. 本端与上游状态都不是 401 / 403（鉴权映射另案处理，不在这里改判）；
3. 有明确超长信号：detail 或 ``upstream_error.original_error_code`` 含
   ``CONTEXT_OVERFLOW_TEXT_MARKERS`` 之一，或 ``upstream_error`` 给出的估算 token 大于窗口。

网关改为直接下发 ``CONTEXT_OVERFLOW_CODES`` 后改判分支可删除（码别名统一保留），移除条件见
``docs/跨仓协作/上下文超长与鉴权错误码映射-联调.md``。
"""

from __future__ import annotations

import dataclasses
import logging
from typing import TYPE_CHECKING, Any

from app.agent.model_failover_constants import (
    CONTEXT_OVERFLOW_AUTH_STATUSES,
    CONTEXT_OVERFLOW_CODES,
    CONTEXT_OVERFLOW_MASKING_CODES,
    CONTEXT_OVERFLOW_TEXT_MARKERS,
    CONTEXT_OVERFLOW_WIRE_CODE,
    HTTP_STATUS_PARAMETER_ERRORS,
)

from .upstream_error import (
    UPSTREAM_ERROR_CONTEXT_WINDOW_TOKENS,
    UPSTREAM_ERROR_ESTIMATED_TOKENS,
    UPSTREAM_ERROR_ORIGINAL_CODE,
)

if TYPE_CHECKING:
    from .errors import UpstreamErrorInfo

logger = logging.getLogger(__name__)


def _has_overflow_text(text: Any) -> bool:
    lowered = str(text or "").lower()
    return any(marker in lowered for marker in CONTEXT_OVERFLOW_TEXT_MARKERS)


def _tokens_exceed_window(upstream: dict[str, Any]) -> bool:
    estimated = upstream.get(UPSTREAM_ERROR_ESTIMATED_TOKENS)
    window = upstream.get(UPSTREAM_ERROR_CONTEXT_WINDOW_TOKENS)
    return isinstance(estimated, int) and isinstance(window, int) and 0 < window < estimated


def is_masked_context_overflow(info: UpstreamErrorInfo) -> bool:
    """*info* 是否是被网关压成参数错误码的上下文超长（判定规则见模块说明）。"""
    code = (info.code or "").upper()
    if code in CONTEXT_OVERFLOW_CODES:
        return False
    if code not in CONTEXT_OVERFLOW_MASKING_CODES and (code or info.status not in HTTP_STATUS_PARAMETER_ERRORS):
        return False
    if {info.status, info.upstream_http_status} & CONTEXT_OVERFLOW_AUTH_STATUSES:
        return False
    upstream = info.upstream_error or {}
    return (
        _has_overflow_text(info.detail)
        or _has_overflow_text(upstream.get(UPSTREAM_ERROR_ORIGINAL_CODE))
        or _tokens_exceed_window(upstream)
    )


def normalize_context_overflow(info: UpstreamErrorInfo) -> UpstreamErrorInfo:
    """被压成参数错误码的超长改判为 ``CONTEXT_OVERFLOW_WIRE_CODE``；其它错误原样返回。

    网关原码记入 ``upstream_error.original_error_code``（已有时不覆盖），前端诊断报告可见。
    原生超长码的别名（``CONTEXT_LENGTH_EXCEEDED``）也统一成前端已登记的码：切换分类不变，只保证前端文案。
    """
    code = (info.code or "").upper()
    if code in CONTEXT_OVERFLOW_CODES and code != CONTEXT_OVERFLOW_WIRE_CODE:
        return dataclasses.replace(info, code=CONTEXT_OVERFLOW_WIRE_CODE)
    if not is_masked_context_overflow(info):
        return info
    original = info.code or str(info.status)
    upstream = {UPSTREAM_ERROR_ORIGINAL_CODE: original, **(info.upstream_error or {})}
    logger.warning(
        "context overflow masked as %s (status=%s upstream_status=%s); treating as %s",
        original,
        info.status,
        info.upstream_http_status,
        CONTEXT_OVERFLOW_WIRE_CODE,
    )
    return dataclasses.replace(info, code=CONTEXT_OVERFLOW_WIRE_CODE, upstream_error=upstream)
