"""ZAI Chat Completions response → ``LlmResult``。

Parser 只做校验与字段组装，结构性转换委托给 ``completions_to_messages_converter``。
非流式响应形如 ``{"id", "request_id", "model", "choices": [{"message",
"finish_reason"}], "usage"}``，与智谱《对话补全》API 文档
``ChatCompletionResponse`` schema 一致。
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
    RESPONSE_KEY_REQUEST_ID,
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
    RESULT_METADATA_ZAI_REQUEST_ID,
)

# 合法的"空 content"终止形态。智谱《对话补全》API 文档 ``finish_reason``
# enum 增加 ``sensitive`` / ``network_error`` / ``model_context_window_exceeded``；
# 把 ``sensitive`` 与 OpenAI ``content_filter`` 等价对待，允许空 content 通过。
_EMPTY_CONTENT_ALLOWED_FINISH_REASONS: frozenset[str] = frozenset(
    {
        "stop",
        "length",
        "content_filter",
        "sensitive",
        "network_error",
        "model_context_window_exceeded",
    }
)
# content_filter / sensitive 占位 block：避免下游在 ``content[0]`` 上爆栈；
# stop_reason 经 ``map_finish_reason`` 自然映射为 ``refusal``。
_CONTENT_FILTER_PLACEHOLDER_BLOCK: dict[str, Any] = {"type": "text", "text": ""}
_REFUSAL_PLACEHOLDER_FINISH_REASONS: frozenset[str] = frozenset({"content_filter", "sensitive"})


def _is_executable_tool_use(block: dict[str, Any]) -> bool:
    """tool_use block 是否具备可执行三要素：type=tool_use + 非空 id + 非空 name。"""
    if block.get("type") != ANTHROPIC_CONTENT_TOOL_USE:
        return False
    bid, bname = block.get("id"), block.get("name")
    return isinstance(bid, str) and bool(bid) and isinstance(bname, str) and bool(bname)


def _has_executable_tool_use_block(blocks: list[dict[str, Any]]) -> bool:
    return any(isinstance(b, dict) and _is_executable_tool_use(b) for b in blocks)


def parse_response(body: dict[str, Any], context: RelayContext) -> LlmResult:
    """将 ZAI Chat Completions JSON 响应解析为统一 ``LlmResult``。

    :raises NonRetryableProviderException: ``choices`` 缺失/为空、非合法 finish_reason
        下空 content、或 ``stop_reason="tool_use"`` 但无真实 tool_use block。

    空 content 容忍：``finish_reason`` ∈ :data:`_EMPTY_CONTENT_ALLOWED_FINISH_REASONS`
    时允许 ``content=[]`` 通过；``content_filter`` / ``sensitive`` 额外注入空 text 占位。
    """
    if not isinstance(body, dict):
        raise NonRetryableProviderException(
            message="zai chat completions body is not a JSON object",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )

    choices = body.get(RESPONSE_KEY_CHOICES)
    if not isinstance(choices, list) or not choices:
        raise NonRetryableProviderException(
            message="zai chat completions response is missing 'choices' array",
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
            if finish_reason in _REFUSAL_PLACEHOLDER_FINISH_REASONS:
                content_blocks = [dict(_CONTENT_FILTER_PLACEHOLDER_BLOCK)]
        else:
            raise NonRetryableProviderException(
                message=(
                    "zai chat completions contains no content blocks after conversion "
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
                "zai chat completions declares stop_reason='tool_use' but contains "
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
    zai_request_id = _optional_str(body.get(RESPONSE_KEY_REQUEST_ID))
    if zai_request_id is not None:
        # 智谱《对话补全》API 文档 ``ChatCompletionResponse.request_id`` 行：
        # "请求 ID"。本仓库将其单独暴露到 metadata，便于上层做平台级排障。
        metadata[RESULT_METADATA_ZAI_REQUEST_ID] = zai_request_id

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
