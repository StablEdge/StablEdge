"""DeepSeek Chat Completions response → ``LlmResult``。

Parser 只做校验与字段组装，结构性转换委托给 ``completions_to_messages_converter``。
非流式响应形如 ``{"id", "model", "choices": [{"message", "finish_reason"}], "usage"}``。

DeepSeek 特性：
  * ``message.reasoning_content`` 已经被 converter 抽成 thinking block。
  * ``usage.prompt_cache_hit_tokens`` / ``prompt_cache_miss_tokens`` 在 metadata
    enrichment 阶段写入 ``deepseek_*`` 字段。
  * 新增 ``insufficient_system_resource`` finish_reason，
    field_mapping 中已映射为 ``max_tokens``，本 parser 不再特殊处理。
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.llm_result import LlmResult
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.services.length_limit_stop import is_length_limit_stop

from . import completions_to_messages_converter as response_converter
from .constants import (
    CHOICE_KEY_FINISH_REASON,
    CHOICE_KEY_MESSAGE,
    DEFAULT_MESSAGE_TYPE,
    DEFAULT_ROLE_ASSISTANT,
    MSG_KEY_ROLE,
    RESPONSE_KEY_CHOICES,
    RESPONSE_KEY_ID,
    RESPONSE_KEY_MODEL,
    RESPONSE_KEY_SERVICE_TIER,
    RESPONSE_KEY_SYSTEM_FINGERPRINT,
    RESPONSE_KEY_USAGE,
)
from .field_mapping import (
    ANTHROPIC_CONTENT_TOOL_USE,
    ANTHROPIC_STOP_REASON_TOOL_USE,
    FINISH_REASON_INSUFFICIENT_SYSTEM_RESOURCE,
    map_finish_reason,
)
from .metadata_keys import (
    RESULT_METADATA_FINISH_REASON,
    RESULT_METADATA_SYSTEM_FINGERPRINT,
)

# 合法的"空 content"终止形态（与 OpenAI 一致）。``insufficient_system_resource``
# 与 ``length`` 同义（上游资源不足导致截断），同样允许空 content。
_EMPTY_CONTENT_ALLOWED_FINISH_REASONS: frozenset[str] = frozenset(
    {
        "stop",
        "length",
        "content_filter",
        FINISH_REASON_INSUFFICIENT_SYSTEM_RESOURCE,
    }
)
_CONTENT_FILTER_PLACEHOLDER_BLOCK: dict[str, Any] = {"type": "text", "text": ""}


def _is_executable_tool_use(block: dict[str, Any]) -> bool:
    """tool_use block 是否具备可执行三要素：type=tool_use + 非空 id + 非空 name。"""
    if block.get("type") != ANTHROPIC_CONTENT_TOOL_USE:
        return False
    bid, bname = block.get("id"), block.get("name")
    return isinstance(bid, str) and bool(bid) and isinstance(bname, str) and bool(bname)


def _has_executable_tool_use_block(blocks: list[dict[str, Any]]) -> bool:
    return any(isinstance(b, dict) and _is_executable_tool_use(b) for b in blocks)


def parse_response(body: dict[str, Any], context: RelayContext) -> LlmResult:
    """将 DeepSeek Chat Completions JSON 响应解析为统一 ``LlmResult``。

    :raises NonRetryableProviderException: ``choices`` 缺失/为空、非合法 finish_reason
        下空 content、或 ``stop_reason="tool_use"`` 但无真实 tool_use block。
    """
    if not isinstance(body, dict):
        raise NonRetryableProviderException(
            message="deepseek chat completions body is not a JSON object",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    choices = body.get(RESPONSE_KEY_CHOICES)
    if not isinstance(choices, list) or not choices:
        raise NonRetryableProviderException(
            message="deepseek chat completions response is missing 'choices' array",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    first = choices[0] if isinstance(choices[0], dict) else {}
    message = first.get(CHOICE_KEY_MESSAGE) if isinstance(first, dict) else None
    if not isinstance(message, dict):
        message = {}

    content_blocks = response_converter.message_to_content_blocks(message)
    finish_reason_raw = first.get(CHOICE_KEY_FINISH_REASON) if isinstance(first, dict) else None
    finish_reason = _optional_str(finish_reason_raw)

    if not content_blocks:
        if finish_reason in _EMPTY_CONTENT_ALLOWED_FINISH_REASONS or is_length_limit_stop(
            finish_reason
        ):
            if finish_reason == "content_filter":
                content_blocks = [dict(_CONTENT_FILTER_PLACEHOLDER_BLOCK)]
        else:
            raise NonRetryableProviderException(
                message=(
                    "deepseek chat completions contains no content blocks after conversion "
                    f"(finish_reason={finish_reason!r})"
                ),
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            )

    usage = response_converter.usage_to_llm_usage(body.get(RESPONSE_KEY_USAGE))
    stop_reason = map_finish_reason(finish_reason)
    if stop_reason == ANTHROPIC_STOP_REASON_TOOL_USE and not _has_executable_tool_use_block(
        content_blocks
    ):
        raise NonRetryableProviderException(
            message=(
                "deepseek chat completions declares stop_reason='tool_use' but contains "
                "no executable tool_use block (missing id / name) "
                f"(finish_reason={finish_reason!r}, content_block_count={len(content_blocks)})"
            ),
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    metadata: dict[str, Any] = {}
    if finish_reason is not None:
        metadata[RESULT_METADATA_FINISH_REASON] = finish_reason
    system_fingerprint = _optional_str(body.get(RESPONSE_KEY_SYSTEM_FINGERPRINT))
    if system_fingerprint is not None:
        metadata[RESULT_METADATA_SYSTEM_FINGERPRINT] = system_fingerprint

    return LlmResult(
        message_id=_optional_str(body.get(RESPONSE_KEY_ID)),
        role=str(message.get(MSG_KEY_ROLE) or DEFAULT_ROLE_ASSISTANT),
        content=content_blocks,
        provider=context.provider.value,
        model=str(body.get(RESPONSE_KEY_MODEL) or context.provider_model),
        stop_reason=stop_reason if stop_reason is not None else finish_reason,
        usage=usage,
        type=DEFAULT_MESSAGE_TYPE,
        stop_sequence=None,
        service_tier=_optional_str(body.get(RESPONSE_KEY_SERVICE_TIER)),
        raw_response=body,
        metadata=metadata,
    )


def _optional_str(value: Any) -> str | None:
    if value is None:
        return None
    return str(value)
