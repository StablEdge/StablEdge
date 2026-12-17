"""Anthropic Messages API response → ``LlmResult``（1:1 直透型 Parser）。

Parser 保持纯函数：
  * 输入 dict（已解析的 JSON body） + ``RelayContext``
  * 输出 ``LlmResult``
  * 仅在响应明显不可消费时抛 ``NonRetryableProviderException``

合法 prompt cache prewarm 响应（``max_tokens=0``）会返回 ``content: []`` +
``stop_reason: "max_tokens"`` + 完整 ``usage``，本 Parser 必须放行而非误判为错误。

更多字段语义参见 Anthropic《Create a Message》文档 Response 章节。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.llm_result import LlmResult, LlmUsage
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.services.length_limit_stop import is_length_limit_stop

from .constants import (
    DEFAULT_MESSAGE_TYPE,
    DEFAULT_ROLE_ASSISTANT,
    RESPONSE_KEY_CONTAINER,
    RESPONSE_KEY_CONTENT,
    RESPONSE_KEY_ID,
    RESPONSE_KEY_MODEL,
    RESPONSE_KEY_ROLE,
    RESPONSE_KEY_STOP_DETAILS,
    RESPONSE_KEY_STOP_REASON,
    RESPONSE_KEY_STOP_SEQUENCE,
    RESPONSE_KEY_TYPE,
    RESPONSE_KEY_USAGE,
    STOP_REASON_MAX_TOKENS,
    USAGE_KEY_CACHE_CREATION_INPUT_TOKENS,
    USAGE_KEY_CACHE_READ_INPUT_TOKENS,
    USAGE_KEY_INPUT_TOKENS,
    USAGE_KEY_OUTPUT_TOKENS,
    USAGE_KEY_SERVICE_TIER,
)
from .usage_aliases import REASONING_TOKEN_ALIASES


def parse_response(body: dict[str, Any], context: RelayContext) -> LlmResult:
    """将 Anthropic Messages API JSON 响应解析为统一 ``LlmResult``。

    :raises NonRetryableProviderException: 当 ``content`` 缺失、不是数组、或
        在“非 prewarm”场景下为空时。
    """
    content = body.get(RESPONSE_KEY_CONTENT)
    if not isinstance(content, list):
        raise NonRetryableProviderException(
            message="anthropic messages response missing content array",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    usage_raw = body.get(RESPONSE_KEY_USAGE) or {}
    if not isinstance(usage_raw, dict):
        usage_raw = {}
    usage = _parse_usage(usage_raw)

    content_blocks: list[dict[str, Any]] = [item for item in content if isinstance(item, dict)]
    stop_reason = _optional_str(body.get(RESPONSE_KEY_STOP_REASON))

    # Empty content is legal for a prompt cache prewarm and for any stop on the
    # output-length limit (budget spent on thinking): both are normal answers.
    if (
        not content_blocks
        and not _is_legal_prewarm_response(content, stop_reason, usage)
        and not is_length_limit_stop(stop_reason)
    ):
        raise NonRetryableProviderException(
            message="anthropic messages response contains no valid content blocks",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    return LlmResult(
        message_id=_optional_str(body.get(RESPONSE_KEY_ID)),
        role=str(body.get(RESPONSE_KEY_ROLE) or DEFAULT_ROLE_ASSISTANT),
        content=content_blocks,
        provider=context.provider.value,
        model=str(body.get(RESPONSE_KEY_MODEL) or context.provider_model),
        stop_reason=stop_reason,
        usage=usage,
        type=str(body.get(RESPONSE_KEY_TYPE) or DEFAULT_MESSAGE_TYPE),
        stop_sequence=_optional_str(body.get(RESPONSE_KEY_STOP_SEQUENCE)),
        service_tier=_extract_service_tier(body, usage_raw),
        container=_extract_dict(body.get(RESPONSE_KEY_CONTAINER)),
        stop_details=_extract_dict(body.get(RESPONSE_KEY_STOP_DETAILS)),
        raw_response=body,
    )


def _is_legal_prewarm_response(
    content: list[Any],
    stop_reason: str | None,
    usage: LlmUsage,
) -> bool:
    """官方 prompt cache prewarm 响应判定。

    上游对 ``max_tokens=0`` 请求返回 ``content: []`` + ``stop_reason: "max_tokens"`` +
    ``output_tokens=0``。此组合视为合法，不抛错。
    """
    return content == [] and stop_reason == STOP_REASON_MAX_TOKENS and usage.output_tokens == 0


def _parse_usage(usage: dict[str, Any]) -> LlmUsage:
    """从 Anthropic ``usage`` 子结构提取统一 token 计量。

    Anthropic 专属嵌套结构（``cache_creation`` TTL 拆分、``server_tool_use`` 对象、
    ``inference_geo`` 等）通过 ``raw_usage`` 保留，不进入结构化字段以避免污染
    跨 provider 共用的 ``LlmUsage``。
    """
    return LlmUsage(
        input_tokens=_safe_int(usage.get(USAGE_KEY_INPUT_TOKENS)),
        output_tokens=_safe_int(usage.get(USAGE_KEY_OUTPUT_TOKENS)),
        cache_creation_input_tokens=_safe_int(usage.get(USAGE_KEY_CACHE_CREATION_INPUT_TOKENS)),
        cache_read_input_tokens=_safe_int(usage.get(USAGE_KEY_CACHE_READ_INPUT_TOKENS)),
        reasoning_tokens=_extract_reasoning_tokens(usage),
        raw_usage=usage,
    )


def _extract_reasoning_tokens(usage: dict[str, Any]) -> int:
    """按别名顺序取第一个能解析为整数的字段，统一标准化到 ``reasoning_tokens``。"""
    for key in REASONING_TOKEN_ALIASES:
        if key not in usage:
            continue
        try:
            return int(usage[key])
        except (TypeError, ValueError):
            continue
    return 0


def _extract_service_tier(body: dict[str, Any], usage: dict[str, Any]) -> str | None:
    """``service_tier`` 在不同时期分别出现在顶层与 usage 内，两处都尝试一次。"""
    candidate = body.get(USAGE_KEY_SERVICE_TIER)
    if isinstance(candidate, str) and candidate:
        return candidate
    inner = usage.get(USAGE_KEY_SERVICE_TIER)
    if isinstance(inner, str) and inner:
        return inner
    return None


def _extract_dict(value: Any) -> dict[str, Any] | None:
    """仅当上游字段为 dict 时返回，避免脏数据污染结构化字段。"""
    if isinstance(value, dict):
        return value
    return None


def _safe_int(value: Any) -> int:
    if value is None:
        return 0
    try:
        return int(value)
    except (TypeError, ValueError):
        return 0


def _optional_str(value: Any) -> str | None:
    if value is None:
        return None
    return str(value)
