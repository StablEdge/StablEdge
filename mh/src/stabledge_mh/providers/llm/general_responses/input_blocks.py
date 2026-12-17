"""Anthropic message content → Responses input items 的逐块路由。

从 ``messages_to_responses_converter.py`` 拆出，专注 content block 分发：
  * ``message_to_items`` 把一条 Anthropic 消息展开为 0..N 条 Responses input items
  * ``content_block_to_input`` 把单个 content block 映射为 Responses input content；
    顶层 item（tool_use / tool_result / thinking）的 flush 行为由 ``_message_to_items``
    维护，避免 inline content 被错误地嵌入到工具调用之间
  * 媒体 / 工具相关的细节落在 ``input_media.py`` / ``input_tool.py``，本文件只做调度
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException

from .constants import (
    INPUT_CONTENT_TYPE_TEXT,
    INPUT_ITEM_TYPE_FUNCTION_CALL,
    INPUT_ITEM_TYPE_FUNCTION_CALL_OUTPUT,
    OUTPUT_CONTENT_TYPE_TEXT,
    OUTPUT_ITEM_TYPE_REASONING,
    ROLE_ASSISTANT,
)
from .input_media import document_block_to_input, image_block_to_input
from .input_tool import (
    thinking_block_to_reasoning_item,
    tool_result_to_input_item,
    tool_use_to_input_item,
)


def message_to_items(*, role: str, content: Any) -> list[dict[str, Any]]:
    """单条 Anthropic message → 0..N 条 Responses input items。

    顶层 items（``function_call`` / ``function_call_output`` / ``reasoning``）会让
    当前累积的 inline content blocks 立即 flush 成一条 ``{role, content:[...]}`` item，
    保证工具调用与消息顺序与 Anthropic 输入一致。
    """
    if isinstance(content, str):
        return [
            {
                "role": role,
                "content": [{"type": text_content_type_for_role(role), "text": content}],
            }
        ]

    if not isinstance(content, list):
        return []

    items: list[dict[str, Any]] = []
    inline_blocks: list[dict[str, Any]] = []

    def flush_inline_blocks() -> None:
        if inline_blocks:
            items.append({"role": role, "content": list(inline_blocks)})
            inline_blocks.clear()

    for block in content:
        if not isinstance(block, dict):
            raise ValidationException(
                "content blocks must be objects",
                code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
                status_code=422,
            )
        block_type = str(block.get("type") or "")
        if block_type == "tool_use" and role == ROLE_ASSISTANT:
            flush_inline_blocks()
            items.append(tool_use_to_input_item(block))
            continue
        if block_type == "tool_result":
            flush_inline_blocks()
            items.append(tool_result_to_input_item(block))
            continue
        converted = content_block_to_input(block, role=role)
        if converted is None:
            continue
        if is_top_level_input_item(converted):
            flush_inline_blocks()
            items.append(converted)
        else:
            inline_blocks.append(converted)

    flush_inline_blocks()
    return items


def content_block_to_input(block: dict[str, Any], *, role: str) -> dict[str, Any] | None:
    """单个 Anthropic content block → 单个 Responses input content。

    不可识别的 block 类型抛 ``ValidationException``（与生产 converter 一致，
    避免静默丢失上游内容）。
    """
    bt = str(block.get("type") or "")
    if not bt:
        raise ValidationException(
            "content block is missing type",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )

    if bt == "text":
        return {"type": text_content_type_for_role(role), "text": str(block.get("text") or "")}

    if bt == "image":
        return image_block_to_input(block)

    if bt == "document":
        return document_block_to_input(block)

    if bt == "thinking":
        if role == ROLE_ASSISTANT:
            return thinking_block_to_reasoning_item(block)
        return None

    if bt == "redacted_thinking":
        # Anthropic-only opaque blob: no Responses wire form, dropped in every role.
        return None

    raise ValidationException(
        f"unsupported content block for Responses input mapping: {bt} (role={role})",
        code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
        status_code=422,
    )


def text_content_type_for_role(role: str) -> str:
    """Responses 中 user 输入用 ``input_text``；assistant 历史输出用 ``output_text``。"""
    if role == ROLE_ASSISTANT:
        return OUTPUT_CONTENT_TYPE_TEXT
    return INPUT_CONTENT_TYPE_TEXT


def is_top_level_input_item(item: dict[str, Any]) -> bool:
    """Responses 顶层 input item。"""
    return str(item.get("type") or "") in {
        INPUT_ITEM_TYPE_FUNCTION_CALL,
        INPUT_ITEM_TYPE_FUNCTION_CALL_OUTPUT,
        OUTPUT_ITEM_TYPE_REASONING,
    }
