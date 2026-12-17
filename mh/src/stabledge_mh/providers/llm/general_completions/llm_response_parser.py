"""OpenAI Chat Completions response → ``LlmResult``。

Parser 只做校验与字段组装，结构性转换委托给 ``completions_to_messages_converter``。
非流式响应形如 ``{"id", "model", "choices": [{"message", "finish_reason"}], "usage"}``。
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
    map_finish_reason,
)
from .metadata_keys import (
    RESULT_METADATA_FINISH_REASON,
    RESULT_METADATA_SYSTEM_FINGERPRINT,
)

# 合法的"空 content"终止形态（stop / length / content_filter，OpenAI 官方语义）。
# ``tool_calls`` / ``function_call`` 不在此集合：``stop_reason="tool_use"`` 必须
# 伴随真实 tool_use block，否则下游 tool loop 被幽灵工具调用误导。
_EMPTY_CONTENT_ALLOWED_FINISH_REASONS: frozenset[str] = frozenset(
    {"stop", "length", "content_filter"}
)
# content_filter 占位 block：避免下游在 ``content[0]`` 上爆栈；``stop_reason``
# 经 ``map_finish_reason`` 自然映射为 ``refusal``。
_CONTENT_FILTER_PLACEHOLDER_BLOCK: dict[str, Any] = {"type": "text", "text": ""}


def _is_executable_tool_use(block: dict[str, Any]) -> bool:
    """tool_use block 是否具备可执行三要素：type=tool_use + 非空 id + 非空 name。

    Anthropic Messages 语义要求 tool_use 必须有 id 与 name 才能让下游 tool loop 调起
    工具并通过 ``tool_use_id`` 回填 ``tool_result``；``input`` 允许为空 dict。
    """
    if block.get("type") != ANTHROPIC_CONTENT_TOOL_USE:
        return False
    bid, bname = block.get("id"), block.get("name")
    return isinstance(bid, str) and bool(bid) and isinstance(bname, str) and bool(bname)


def _has_executable_tool_use_block(blocks: list[dict[str, Any]]) -> bool:
    return any(isinstance(b, dict) and _is_executable_tool_use(b) for b in blocks)


def parse_response(body: dict[str, Any], context: RelayContext) -> LlmResult:
    """将 Chat Completions JSON 响应解析为统一 ``LlmResult``。

    :raises NonRetryableProviderException: ``choices`` 缺失/为空、非合法 finish_reason
        下空 content、或 ``stop_reason="tool_use"`` 但无真实 tool_use block。

    空 content 容忍：``finish_reason`` ∈ :data:`_EMPTY_CONTENT_ALLOWED_FINISH_REASONS`
    时允许 ``content=[]`` 通过；``content_filter`` 额外注入空 text 占位。
    """
    if not isinstance(body, dict):
        raise NonRetryableProviderException(
            message="openai chat completions body is not a JSON object",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    choices = body.get(RESPONSE_KEY_CHOICES)
    if not isinstance(choices, list) or not choices:
        raise NonRetryableProviderException(
            message="openai chat completions response is missing 'choices' array",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    first = choices[0] if isinstance(choices[0], dict) else {}
    message = first.get(CHOICE_KEY_MESSAGE) if isinstance(first, dict) else None
    if not isinstance(message, dict):
        message = {}

    content_blocks = response_converter.message_to_content_blocks(message)
    finish_reason_raw = first.get(CHOICE_KEY_FINISH_REASON) if isinstance(first, dict) else None
    finish_reason = _optional_str(finish_reason_raw)
    rules = getattr(context, "wire_rules", None)
    if rules is not None:
        finish_reason = rules.finish_reason(finish_reason) or finish_reason

    if not content_blocks:
        if finish_reason in _EMPTY_CONTENT_ALLOWED_FINISH_REASONS or is_length_limit_stop(
            finish_reason
        ):
            if finish_reason == "content_filter":
                content_blocks = [dict(_CONTENT_FILTER_PLACEHOLDER_BLOCK)]
            # 其余合法 finish_reason 保留空 content=[]
        else:
            raise NonRetryableProviderException(
                message=(
                    "openai chat completions contains no content blocks after conversion "
                    f"(finish_reason={finish_reason!r})"
                ),
                code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
            )

    usage = response_converter.usage_to_llm_usage(
        body.get(RESPONSE_KEY_USAGE),
        extended_cache=rules is not None and rules.extended_cache_usage,
    )
    stop_reason = map_finish_reason(finish_reason)
    # ``stop_reason="tool_use"`` 不变式：必须有**可执行**的 tool_use block
    # （type=tool_use + 非空 id + 非空 name）；缺失任意一项时下游 tool loop
    # 无法调起工具或回填 ``tool_result``，按畸形响应处理。
    if stop_reason == ANTHROPIC_STOP_REASON_TOOL_USE and not _has_executable_tool_use_block(
        content_blocks
    ):
        raise NonRetryableProviderException(
            message=(
                "openai chat completions declares stop_reason='tool_use' but contains "
                "no executable tool_use block (missing id / name) "
                f"(finish_reason={finish_reason!r}, content_block_count={len(content_blocks)})"
            ),
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    metadata: dict[str, Any] = {}
    if finish_reason is not None:
        # The upstream's own reason, before any ``finish_reason_map``.
        metadata[RESULT_METADATA_FINISH_REASON] = _optional_str(finish_reason_raw)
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
