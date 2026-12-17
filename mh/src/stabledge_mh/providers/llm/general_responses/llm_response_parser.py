"""OpenAI Responses API response → ``LlmResult``。

Parser 只做校验与字段组装，结构性转换委托给 ``responses_to_messages_converter``。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.llm_result import LlmResult
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.services.length_limit_stop import responses_hit_length_limit

from . import responses_to_messages_converter as response_converter
from .constants import (
    ANTHROPIC_CONTENT_TOOL_USE,
    DEFAULT_MESSAGE_TYPE,
    DEFAULT_ROLE_ASSISTANT,
    OUTPUT_ITEM_TYPE_FUNCTION_CALL,
)
from .field_mapping import map_stop_reason
from .metadata_keys import RESULT_METADATA_INCOMPLETE_REASON, RESULT_METADATA_STATUS


def parse_response(body: dict[str, Any], context: RelayContext) -> LlmResult:
    """将 Responses API JSON 响应解析为统一 ``LlmResult``。

    :raises NonRetryableProviderException: 当 ``output`` 缺失或转换后无任何
        content block 可用（避免畸形响应静默穿透）。
    """
    if not isinstance(body, dict):
        raise NonRetryableProviderException(
            message="openai responses body is not a JSON object",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    output = body.get("output")
    if not isinstance(output, list):
        raise NonRetryableProviderException(
            message="openai responses response is missing 'output' array",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    content_blocks = response_converter.output_to_content_blocks(output)
    if not content_blocks:
        # 兜底：上游可能仅返回 ``output_text`` 而非完整 output items（极少数代理路径）
        output_text = body.get("output_text")
        if isinstance(output_text, str) and output_text.strip():
            content_blocks = [{"type": "text", "text": output_text}]
    if not content_blocks and not responses_hit_length_limit(body):
        raise NonRetryableProviderException(
            message="openai responses contains no content blocks after conversion",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    usage = response_converter.usage_to_llm_usage(body.get("usage"))

    status = _optional_str(body.get("status"))
    incomplete_reason = _extract_incomplete_reason(body)
    has_function_call = any(
        isinstance(item, dict) and str(item.get("type") or "") == OUTPUT_ITEM_TYPE_FUNCTION_CALL
        for item in output
    ) or any(block.get("type") == ANTHROPIC_CONTENT_TOOL_USE for block in content_blocks)

    stop_reason = map_stop_reason(
        status=status,
        incomplete_reason=incomplete_reason,
        has_function_call=has_function_call,
    )

    metadata: dict[str, Any] = {}
    if status is not None:
        metadata[RESULT_METADATA_STATUS] = status
    if incomplete_reason is not None:
        metadata[RESULT_METADATA_INCOMPLETE_REASON] = incomplete_reason

    return LlmResult(
        message_id=_optional_str(body.get("id")),
        role=DEFAULT_ROLE_ASSISTANT,
        content=content_blocks,
        provider=context.provider.value,
        model=str(body.get("model") or context.provider_model),
        stop_reason=stop_reason if stop_reason is not None else status,
        usage=usage,
        type=DEFAULT_MESSAGE_TYPE,
        stop_sequence=None,
        service_tier=_optional_str(body.get("service_tier")),
        raw_response=body,
        metadata=metadata,
    )


def _extract_incomplete_reason(body: dict[str, Any]) -> str | None:
    """从 ``incomplete_details.reason`` 抽取 Responses incomplete 原因。"""
    details = body.get("incomplete_details")
    if not isinstance(details, dict):
        return None
    reason = details.get("reason")
    if isinstance(reason, str) and reason:
        return reason
    return None


def _optional_str(value: Any) -> str | None:
    if value is None:
        return None
    return str(value)
