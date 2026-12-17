"""Anthropic Messages 语义 → DeepSeek Chat Completions wire payload。

只做"结构性"转换，不做 wire 字段过滤和默认值兜底（后者属于 builder）。
本模块严格保持纯函数。

DeepSeek 差异要点（参考 ``docs/Completions/1.Thinking Mode.md`` /
``docs/Completions/6.Tool Calls.md``）：
  * Assistant ``thinking`` block → 合并为 message 顶层 ``reasoning_content``
    字段（与 ``content`` 同级）。``docs/Completions/1.Thinking Mode.md``
    "Key Rules for reasoning_content Handling"：当思考模式开启 + 历史中含
    ``tool_calls`` 时，对应的 assistant 消息必须携带 ``reasoning_content``，
    否则上游 400 ``invalid_request_error``。
  * ``tool_use`` (assistant) → ``message.tool_calls[].function.{name,arguments}``
  * ``tool_result`` (user) → 独立的 ``{role:"tool", tool_call_id, content}`` 消息
  * user ``image`` block → DeepSeek ``image_url`` part，支持 Base64 data URL
    和公开 HTTP(S) URL；``document`` / ``video`` 仍由 adapter 入口拒绝。
  * ``redacted_thinking`` block：当前作为不可解码思考占位符忽略——DeepSeek 上游
    不支持 Anthropic 风格 ``redacted_thinking`` wire 表示。
  * 带 ``tool_calls`` 却没有非空 ``reasoning_content`` 的 assistant 消息会被记录为
    :class:`ReasoningGap`（本模块只记录、不填充）；是否补占位由 builder 按最终
    上送的 thinking 开关决定（见 ``llm_request_builder``）。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.providers.llm.tool_schema_explicit_type import apply_tool_schema_policy

from .constants import (
    FUNCTION_KEY_ARGUMENTS,
    FUNCTION_KEY_DESCRIPTION,
    FUNCTION_KEY_NAME,
    FUNCTION_KEY_PARAMETERS,
    MSG_KEY_CONTENT,
    MSG_KEY_NAME,
    MSG_KEY_REASONING_CONTENT,
    MSG_KEY_ROLE,
    MSG_KEY_TOOL_CALL_ID,
    MSG_KEY_TOOL_CALLS,
    ROLE_ASSISTANT,
    ROLE_SYSTEM,
    ROLE_TOOL,
    ROLE_USER,
    TOOL_CALL_KEY_FUNCTION,
    TOOL_CALL_KEY_ID,
    TOOL_CALL_KEY_TYPE,
    TOOL_KEY_FUNCTION,
    TOOL_KEY_STRICT,
    TOOL_KEY_TYPE,
    TOOL_TYPE_FUNCTION,
)
from .input_media import image_block_to_chat_part

# ---------------------------------------------------------------------------
# Anthropic block 类型字面量（仅在本 converter 内部识别 Anthropic 输入形态时使用）
# ---------------------------------------------------------------------------
_BLOCK_TYPE_TEXT = "text"
_BLOCK_TYPE_TOOL_USE = "tool_use"
_BLOCK_TYPE_TOOL_RESULT = "tool_result"
_BLOCK_TYPE_THINKING = "thinking"
_BLOCK_TYPE_IMAGE = "image"
# redacted_thinking 内容不回传（DeepSeek 无对应 wire 字段），仅用于识别 reasoning 缺失原因。
_BLOCK_TYPE_REDACTED_THINKING = "redacted_thinking"
# document / video 由 adapter 入口先行拒绝。


class ReasoningGapReason(str, Enum):
    """带 ``tool_calls`` 的 assistant 消息缺少非空 ``reasoning_content`` 的原因。"""

    # 该轮没有任何 thinking / redacted_thinking block（如前半段由别的模型作答）。
    NO_THINKING = "no_thinking"
    # 有 thinking block，但拼接后的文本为空（或仅空白）。
    EMPTY_THINKING = "empty_thinking"
    # 只有 redacted_thinking block（内容不可解码，不回传）。
    REDACTED_THINKING_ONLY = "redacted_thinking_only"


@dataclass(slots=True)
class ReasoningGap:
    """一条缺非空 ``reasoning_content`` 的 assistant tool-call 消息。

    :ivar message: 转换结果中的 assistant message（同一对象引用，builder 可原地补字段）。
    :ivar reason: 缺失原因，仅用于日志统计。
    """

    message: dict[str, Any]
    reason: ReasoningGapReason


@dataclass(slots=True)
class ChatMessagesConversion:
    """:func:`messages_to_chat_messages_with_gaps` 的返回值。

    :ivar messages: DeepSeek Chat Completions ``messages``。
    :ivar reasoning_gaps: ``messages`` 中缺非空 ``reasoning_content`` 的 tool-call 轮次。
    """

    messages: list[dict[str, Any]] = field(default_factory=list)
    reasoning_gaps: list[ReasoningGap] = field(default_factory=list)


def system_to_messages(system: Any) -> list[dict[str, Any]]:
    """``LlmRequest.system`` → Chat Completions ``messages`` 头部 system 消息。

    * ``None`` -> 空列表
    * ``str`` -> 单条 ``{"role":"system","content":"..."}``
    * ``list[block]`` -> 拼接所有 text block 的 ``text`` 字段
    """
    if system is None:
        return []
    if isinstance(system, str):
        return [{MSG_KEY_ROLE: ROLE_SYSTEM, MSG_KEY_CONTENT: system}]
    if isinstance(system, list):
        text_parts: list[str] = []
        for block in system:
            if not isinstance(block, dict):
                continue
            if str(block.get("type") or "") == _BLOCK_TYPE_TEXT:
                text_parts.append(str(block.get("text") or ""))
        if not text_parts:
            return []
        return [{MSG_KEY_ROLE: ROLE_SYSTEM, MSG_KEY_CONTENT: "\n".join(text_parts)}]
    return []


def messages_to_chat_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Anthropic 风格 ``messages`` → DeepSeek Chat Completions ``messages``。

    每条 Anthropic 消息可能展开为 1 条或多条 Chat Completions 消息（``tool_result``
    需要拆出独立 ``role:tool`` 消息）。Assistant message 上的 ``name`` 字段透传。
    """
    return messages_to_chat_messages_with_gaps(messages).messages


def messages_to_chat_messages_with_gaps(
    messages: list[dict[str, Any]],
) -> ChatMessagesConversion:
    """同 :func:`messages_to_chat_messages`，另外返回缺非空 ``reasoning_content`` 的 tool-call 轮次。

    只记录、不修改：是否补占位取决于上送 body 的 thinking 开关，由 builder 决定。
    """
    conversion = ChatMessagesConversion()
    for message in messages:
        if not isinstance(message, dict):
            continue
        raw_role = str(message.get(MSG_KEY_ROLE) or ROLE_USER)
        role = raw_role if raw_role in {ROLE_USER, ROLE_ASSISTANT, ROLE_SYSTEM} else ROLE_USER
        content = message.get(MSG_KEY_CONTENT)
        name = message.get(MSG_KEY_NAME)
        converted, gap = _anthropic_message_to_openai(
            role=role,
            content=content,
            name=str(name) if isinstance(name, str) and name else None,
        )
        conversion.messages.extend(converted)
        if gap is not None:
            conversion.reasoning_gaps.append(gap)
    return conversion


def tools_to_chat_tools(
    tools: list[dict[str, Any]] | None,
    *,
    tool_schema_policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH,
) -> list[dict[str, Any]] | None:
    """Anthropic ``tools`` → DeepSeek Chat Completions ``tools``。

    Anthropic 形态::

        {"name": "...", "description": "...", "input_schema": {...}, "strict": true|false}

    DeepSeek 形态（``docs/Completions/6.Tool Calls.md``）::

        {"type": "function",
         "function": {"name": "...", "description": "...",
                      "parameters": {...}, "strict": true|false}}

    DeepSeek ``strict`` 严格模式属于 beta 能力（单独 endpoint），首版透传但
    不主动切换 endpoint。
    """
    if not tools:
        return None
    out: list[dict[str, Any]] = []
    for tool in tools:
        if not isinstance(tool, dict):
            continue
        parameters = apply_tool_schema_policy(
            tool.get("input_schema") or {"type": "object", "properties": {}},
            tool_name=str(tool.get(MSG_KEY_NAME) or ""),
            policy=tool_schema_policy,
        )
        function_payload: dict[str, Any] = {
            FUNCTION_KEY_NAME: str(tool.get(MSG_KEY_NAME) or ""),
            FUNCTION_KEY_DESCRIPTION: str(tool.get("description") or ""),
            FUNCTION_KEY_PARAMETERS: parameters,
        }
        strict_value = tool.get(TOOL_KEY_STRICT)
        if isinstance(strict_value, bool):
            function_payload[TOOL_KEY_STRICT] = strict_value
        out.append(
            {
                TOOL_KEY_TYPE: TOOL_TYPE_FUNCTION,
                TOOL_KEY_FUNCTION: function_payload,
            }
        )
    return out or None


# ---------------------------------------------------------------------------
# 内部 helpers
# ---------------------------------------------------------------------------
def _anthropic_message_to_openai(
    *,
    role: str,
    content: Any,
    name: str | None,
) -> tuple[list[dict[str, Any]], ReasoningGap | None]:
    """单条 Anthropic message → 1+ 条 DeepSeek Chat Completions messages。

    空 list 或非 list/str 内容：返回 ``{"role": role, "content": ""}`` 占位，
    避免静默丢弃用户提供的轮次（多轮对话中上下文索引必须严格对齐）。

    第二个返回值：该条 assistant 消息带 ``tool_calls`` 却无非空 reasoning 时为
    :class:`ReasoningGap`，否则为 ``None``（str / 空 content 不可能带 tool_calls）。
    """
    if isinstance(content, str):
        item: dict[str, Any] = {MSG_KEY_ROLE: role, MSG_KEY_CONTENT: content}
        _apply_assistant_extensions(item, role=role, name=name)
        return [item], None
    if not isinstance(content, list) or not content:
        item = {MSG_KEY_ROLE: role, MSG_KEY_CONTENT: ""}
        _apply_assistant_extensions(item, role=role, name=name)
        return [item], None

    primary_parts: list[dict[str, Any]] = []
    has_image = False
    has_thinking_block = False
    has_redacted_thinking_block = False
    reasoning_parts: list[str] = []
    assistant_tool_calls: list[dict[str, Any]] = []
    tool_messages: list[dict[str, Any]] = []

    for block in content:
        if not isinstance(block, dict):
            continue
        block_type = str(block.get("type") or "")
        if block_type == _BLOCK_TYPE_TEXT:
            primary_parts.append({"type": "text", "text": str(block.get("text") or "")})
        elif block_type == _BLOCK_TYPE_IMAGE and role == ROLE_USER:
            primary_parts.append(image_block_to_chat_part(block))
            has_image = True
        elif block_type == _BLOCK_TYPE_TOOL_USE and role == ROLE_ASSISTANT:
            assistant_tool_calls.append(_tool_use_to_openai(block))
        elif block_type == _BLOCK_TYPE_TOOL_RESULT:
            tool_messages.append(_tool_result_to_openai_message(block))
        elif block_type == _BLOCK_TYPE_THINKING and role == ROLE_ASSISTANT:
            has_thinking_block = True
            reasoning_parts.append(str(block.get("thinking") or ""))
        elif block_type == _BLOCK_TYPE_REDACTED_THINKING and role == ROLE_ASSISTANT:
            has_redacted_thinking_block = True

    messages: list[dict[str, Any]] = []
    gap: ReasoningGap | None = None
    primary_content: Any = _build_primary_content(
        primary_parts,
        role,
        preserve_parts=has_image,
    )
    if (
        primary_content is not None
        or assistant_tool_calls
        or (role == ROLE_ASSISTANT and not tool_messages)
    ):
        item = {MSG_KEY_ROLE: role}
        item[MSG_KEY_CONTENT] = primary_content if primary_content is not None else ""
        if assistant_tool_calls:
            item[MSG_KEY_TOOL_CALLS] = assistant_tool_calls
            if not primary_parts:
                item[MSG_KEY_CONTENT] = None
        _apply_assistant_extensions(
            item,
            role=role,
            name=name,
            reasoning_text="".join(reasoning_parts) if reasoning_parts else None,
        )
        messages.append(item)
        if assistant_tool_calls:
            gap_reason = _reasoning_gap_reason(
                item,
                has_thinking_block=has_thinking_block,
                has_redacted_thinking_block=has_redacted_thinking_block,
            )
            if gap_reason is not None:
                gap = ReasoningGap(message=item, reason=gap_reason)
    messages.extend(tool_messages)
    return messages, gap


def _reasoning_gap_reason(
    item: dict[str, Any],
    *,
    has_thinking_block: bool,
    has_redacted_thinking_block: bool,
) -> ReasoningGapReason | None:
    """带 tool_calls 的 assistant message 是否缺非空 ``reasoning_content``，缺则给出原因。

    仅空白的 reasoning 视同空；空 thinking 与 redacted_thinking 同时出现时归为
    ``EMPTY_THINKING``。
    """
    reasoning = item.get(MSG_KEY_REASONING_CONTENT)
    if isinstance(reasoning, str) and reasoning.strip():
        return None
    if has_thinking_block:
        return ReasoningGapReason.EMPTY_THINKING
    if has_redacted_thinking_block:
        return ReasoningGapReason.REDACTED_THINKING_ONLY
    return ReasoningGapReason.NO_THINKING


def _build_primary_content(
    parts: list[dict[str, Any]],
    role: str,
    *,
    preserve_parts: bool = False,
) -> Any:
    """组装 message content；含图片时保留有序的 content parts。"""
    if parts:
        if preserve_parts:
            return parts
        if len(parts) == 1:
            return parts[0]["text"]
        return "\n".join(part["text"] for part in parts)
    if role == ROLE_ASSISTANT:
        return ""
    return None


def _apply_assistant_extensions(
    item: dict[str, Any],
    *,
    role: str,
    name: str | None,
    reasoning_text: str | None = None,
) -> None:
    """在 assistant message 上附加 DeepSeek 专属字段（``name`` / ``reasoning_content``）。

    ``reasoning_content`` 与 ``content`` 同级；DeepSeek 思考模式下携带
    ``tool_calls`` 的历史 assistant 轮次若缺失 ``reasoning_content`` 上游
    会 400（``docs/Completions/1.Thinking Mode.md`` "Key Rules"）。
    本函数确保从 Anthropic ``thinking`` block 抽取的 reasoning 文本被回填。
    """
    if role != ROLE_ASSISTANT:
        return
    if name:
        item[MSG_KEY_NAME] = name
    if reasoning_text:
        item[MSG_KEY_REASONING_CONTENT] = reasoning_text


def _tool_use_to_openai(block: dict[str, Any]) -> dict[str, Any]:
    """Anthropic assistant ``tool_use`` block → Chat Completions ``tool_call``。"""
    arguments = block.get("input")
    if not isinstance(arguments, dict):
        arguments = {}
    return {
        TOOL_CALL_KEY_ID: str(block.get("id") or ""),
        TOOL_CALL_KEY_TYPE: TOOL_TYPE_FUNCTION,
        TOOL_CALL_KEY_FUNCTION: {
            FUNCTION_KEY_NAME: str(block.get("name") or ""),
            FUNCTION_KEY_ARGUMENTS: json.dumps(arguments, ensure_ascii=False),
        },
    }


def _tool_result_to_openai_message(block: dict[str, Any]) -> dict[str, Any]:
    """Anthropic user ``tool_result`` block → Chat Completions ``role:tool`` 消息。"""
    return {
        MSG_KEY_ROLE: ROLE_TOOL,
        MSG_KEY_TOOL_CALL_ID: str(block.get("tool_use_id") or block.get("id") or ""),
        MSG_KEY_CONTENT: _tool_result_content_to_text(block.get("content")),
    }


def _tool_result_content_to_text(content: Any) -> str:
    """Anthropic tool_result content (str | list[block]) → Chat Completions tool content。

    Chat Completions ``role:tool`` 消息的 ``content`` 必须为字符串，
    将 Anthropic 嵌套 block 列表打平为多行文本。
    """
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == _BLOCK_TYPE_TEXT:
                parts.append(str(item.get("text") or ""))
            elif item is not None:
                parts.append(str(item))
        return "\n".join(parts)
    if content is None:
        return ""
    return str(content)
