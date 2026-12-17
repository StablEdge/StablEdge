"""Anthropic Messages 语义 → OpenAI Chat Completions wire payload。

只做"结构性"转换，不做 wire 字段过滤和默认值兜底（后者属于 builder）。
本模块严格保持纯函数；输入 Anthropic 风格 ``messages`` / ``tools`` 等，
输出符合 OpenAI《Audio and speech》指南 / OpenAI《Function calling》指南
的 Chat Completions 形态。

转换映射要点（语义对齐 ``app/application/converters/anthropic_to_openai_chat.py``）：
  * Anthropic ``image`` block (base64 / url) → Chat Completions ``image_url`` block
  * Anthropic ``tool_use`` (assistant) → ``message.tool_calls[].function.{name,arguments}``
  * Anthropic ``tool_result`` (user) → 独立的 ``{role:"tool", tool_call_id, content}`` 消息
  * Anthropic ``thinking`` (assistant) → 删除（Chat Completions 不接受 thinking 输入；
    某些上游用 ``reasoning_content`` 字段返回，但作为输入不传）
"""

from __future__ import annotations

import json
from typing import Any

from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.providers.llm.tool_schema_explicit_type import apply_tool_schema_policy

from .constants import (
    CONTENT_TYPE_IMAGE_URL,
    CONTENT_TYPE_TEXT,
    FUNCTION_KEY_ARGUMENTS,
    FUNCTION_KEY_DESCRIPTION,
    FUNCTION_KEY_NAME,
    FUNCTION_KEY_PARAMETERS,
    IMAGE_URL_KEY_URL,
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
    TOOL_KEY_TYPE,
    TOOL_TYPE_FUNCTION,
)

# ---------------------------------------------------------------------------
# Anthropic block 类型字面量（仅在本 converter 内部识别 Anthropic 输入形态时使用）
# ---------------------------------------------------------------------------
_BLOCK_TYPE_TEXT = "text"
_BLOCK_TYPE_IMAGE = "image"
_BLOCK_TYPE_TOOL_USE = "tool_use"
_BLOCK_TYPE_TOOL_RESULT = "tool_result"
_BLOCK_TYPE_THINKING = "thinking"
_BLOCK_TYPE_REDACTED_THINKING = "redacted_thinking"
_BLOCK_TYPE_DOCUMENT = "document"

# Some servers reject a thinking-mode tool-call turn without any reasoning.
REASONING_CONTENT_PLACEHOLDER = " "

_IMAGE_SOURCE_TYPE_KEY = "type"
_IMAGE_SOURCE_TYPE_BASE64 = "base64"
_IMAGE_SOURCE_TYPE_URL = "url"
_IMAGE_SOURCE_KEY_DATA = "data"
_IMAGE_SOURCE_KEY_MEDIA_TYPE = "media_type"
_IMAGE_SOURCE_KEY_URL = "url"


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


def messages_to_chat_messages(
    messages: list[dict[str, Any]],
    *,
    echo_reasoning: bool = False,
    reasoning_placeholder: bool = False,
) -> list[dict[str, Any]]:
    """Anthropic 风格 ``messages`` → Chat Completions ``messages``。

    每条 Anthropic 消息可能展开为 1 条或多条 Chat Completions 消息（``tool_result``
    需要拆出独立 ``role:tool`` 消息）。

    ``echo_reasoning`` (wire rule ``reasoning_history: echo``): assistant
    thinking blocks go back as ``reasoning_content``; with
    ``reasoning_placeholder`` an assistant tool-call turn without thinking
    gets a one-space ``reasoning_content``. Defaults keep today's output.
    """
    out: list[dict[str, Any]] = []
    for message in messages:
        if not isinstance(message, dict):
            continue
        raw_role = str(message.get(MSG_KEY_ROLE) or ROLE_USER)
        role = raw_role if raw_role in {ROLE_USER, ROLE_ASSISTANT, ROLE_SYSTEM} else ROLE_USER
        content = message.get(MSG_KEY_CONTENT)
        converted = _anthropic_message_to_openai(role=role, content=content)
        if echo_reasoning and role == ROLE_ASSISTANT:
            _echo_reasoning(converted, content, placeholder=reasoning_placeholder)
        out.extend(converted)
    return out


def _echo_reasoning(converted: list[dict[str, Any]], content: Any, *, placeholder: bool) -> None:
    """Put the turn's thinking text on its assistant message as ``reasoning_content``."""
    target = next((item for item in converted if item.get(MSG_KEY_ROLE) == ROLE_ASSISTANT), None)
    if target is None:
        return
    thinking = ""
    if isinstance(content, list):
        thinking = "".join(
            str(block.get(_BLOCK_TYPE_THINKING) or "")
            for block in content
            if isinstance(block, dict) and block.get("type") == _BLOCK_TYPE_THINKING
        )
    if thinking:
        target[MSG_KEY_REASONING_CONTENT] = thinking
    elif placeholder and target.get(MSG_KEY_TOOL_CALLS):
        target[MSG_KEY_REASONING_CONTENT] = REASONING_CONTENT_PLACEHOLDER


def tools_to_chat_tools(
    tools: list[dict[str, Any]] | None,
    *,
    tool_schema_policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH,
) -> list[dict[str, Any]] | None:
    """Anthropic ``tools`` → Chat Completions ``tools``。

    Anthropic 形态::

        {"name": "...", "description": "...", "input_schema": {...}}

    Chat Completions 形态（OpenAI《Function calling》指南）::

        {"type": "function",
         "function": {"name": "...", "description": "...", "parameters": {...}}}

    ``None`` / 空列表 / 全部非 dict -> 返回 ``None``。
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
        out.append(
            {
                TOOL_KEY_TYPE: TOOL_TYPE_FUNCTION,
                TOOL_KEY_FUNCTION: {
                    FUNCTION_KEY_NAME: str(tool.get(MSG_KEY_NAME) or ""),
                    FUNCTION_KEY_DESCRIPTION: str(tool.get("description") or ""),
                    FUNCTION_KEY_PARAMETERS: parameters,
                },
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
) -> list[dict[str, Any]]:
    """单条 Anthropic message → 1+ 条 Chat Completions messages。

    空 list 或非 list/str 内容：返回 ``{"role": role, "content": ""}`` 占位，
    避免静默丢弃用户提供的轮次（多轮对话中上下文索引必须严格对齐）。
    """
    if isinstance(content, str):
        return [{MSG_KEY_ROLE: role, MSG_KEY_CONTENT: content}]
    if not isinstance(content, list):
        return [{MSG_KEY_ROLE: role, MSG_KEY_CONTENT: ""}]
    if not content:
        return [{MSG_KEY_ROLE: role, MSG_KEY_CONTENT: ""}]

    text_parts: list[dict[str, Any]] = []
    image_parts: list[dict[str, Any]] = []
    assistant_tool_calls: list[dict[str, Any]] = []
    tool_messages: list[dict[str, Any]] = []

    for block in content:
        if not isinstance(block, dict):
            continue
        block_type = str(block.get("type") or "")
        if block_type == _BLOCK_TYPE_TEXT:
            text_parts.append({"type": CONTENT_TYPE_TEXT, "text": str(block.get("text") or "")})
        elif block_type == _BLOCK_TYPE_IMAGE:
            converted = _image_block_to_openai(block)
            if converted is not None:
                image_parts.append(converted)
        elif block_type == _BLOCK_TYPE_TOOL_USE and role == ROLE_ASSISTANT:
            assistant_tool_calls.append(_tool_use_to_openai(block))
        elif block_type == _BLOCK_TYPE_TOOL_RESULT:
            tool_messages.append(_tool_result_to_openai_message(block))
        # thinking / redacted_thinking / document 不进入 Chat Completions 输入。
        # document 当前不支持（OpenAI Chat Completions wire 无对应字段），如有需要后续可拓展。

    messages: list[dict[str, Any]] = []
    primary_content: Any = _build_primary_content(text_parts, image_parts, role)
    if (
        primary_content is not None
        or assistant_tool_calls
        or (role == ROLE_ASSISTANT and not tool_messages)
    ):
        item: dict[str, Any] = {MSG_KEY_ROLE: role}
        item[MSG_KEY_CONTENT] = primary_content if primary_content is not None else ""
        if assistant_tool_calls:
            item[MSG_KEY_TOOL_CALLS] = assistant_tool_calls
            # OpenAI 规范：assistant tool_calls 时 content 允许为 ``null``。
            if not text_parts and not image_parts:
                item[MSG_KEY_CONTENT] = None
        messages.append(item)
    messages.extend(tool_messages)
    return messages


def _build_primary_content(
    text_parts: list[dict[str, Any]],
    image_parts: list[dict[str, Any]],
    role: str,
) -> Any:
    """组装 user/assistant message 主体 content。

    * 纯文本 -> 直接字符串（OpenAI 历史最稳形态）
    * 含图像 -> 列表形态
    * 全空且非 assistant -> ``None``（让上层决定是否要发出该 message）
    """
    if image_parts:
        # 多模态形态：将文本与图像合并为 content array
        combined: list[dict[str, Any]] = []
        if not text_parts:
            combined.append({"type": CONTENT_TYPE_TEXT, "text": ""})
        else:
            combined.extend(text_parts)
        combined.extend(image_parts)
        return combined
    if text_parts:
        if len(text_parts) == 1:
            return text_parts[0]["text"]
        return "\n".join(part["text"] for part in text_parts)
    if role == ROLE_ASSISTANT:
        return ""
    return None


def _image_block_to_openai(block: dict[str, Any]) -> dict[str, Any] | None:
    """Anthropic ``image`` block → Chat Completions ``image_url`` block。

    Anthropic source 类型：
      * ``{"type":"base64", "media_type":"image/jpeg", "data":"<b64>"}``
      * ``{"type":"url", "url":"https://..."}``

    Chat Completions wire 形态（Chat Completions API spec）::

        {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,..."}}
        {"type": "image_url", "image_url": {"url": "https://..."}}
    """
    source = block.get("source")
    if not isinstance(source, dict):
        return None
    src_type = str(source.get(_IMAGE_SOURCE_TYPE_KEY) or "")
    if src_type == _IMAGE_SOURCE_TYPE_BASE64:
        media_type = str(source.get(_IMAGE_SOURCE_KEY_MEDIA_TYPE) or "image/jpeg")
        data = str(source.get(_IMAGE_SOURCE_KEY_DATA) or "")
        if not data:
            return None
        return {
            "type": CONTENT_TYPE_IMAGE_URL,
            CONTENT_TYPE_IMAGE_URL: {IMAGE_URL_KEY_URL: f"data:{media_type};base64,{data}"},
        }
    if src_type == _IMAGE_SOURCE_TYPE_URL:
        url = str(source.get(_IMAGE_SOURCE_KEY_URL) or "")
        if not url:
            return None
        return {
            "type": CONTENT_TYPE_IMAGE_URL,
            CONTENT_TYPE_IMAGE_URL: {IMAGE_URL_KEY_URL: url},
        }
    return None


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
    将 Anthropic 嵌套 block 列表打平为多行文本（与
    ``app/application/converters/anthropic_to_openai_chat.py::_tool_result_content``
    行为一致）。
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
