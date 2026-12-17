"""Anthropic Messages 语义 → Qwen Chat Completions wire payload。

只做"结构性"转换，不做 wire 字段过滤和默认值兜底（后者属于 builder）。
本模块严格保持纯函数。

Qwen 差异要点（参考百炼《OpenAI 兼容 - Chat》文档 "User Message" / "Assistant
Message" / "preserve_thinking" / "图像输入" 章节）：
  * Anthropic ``image`` block (base64 / url) → Chat Completions ``image_url``
    block（``{"type":"image_url", "image_url":{"url":"..."}}``）。Qwen 与
    DashScope 同时支持 ``data:<mime>;base64,...`` Data URL 与公网 URL，
    与 ``general_completions`` 同形。
  * Anthropic ``tool_use`` (assistant) → ``message.tool_calls[].function
    .{name,arguments}``
  * Anthropic ``tool_result`` (user) → 独立的 ``{role:"tool", tool_call_id,
    content}`` 消息
  * Assistant ``thinking`` block → 合并为 message 顶层 ``reasoning_content``
    字段（与 ``content`` 同级）。Qwen ``preserve_thinking=true`` 时上游会
    将历史 ``reasoning_content`` 拼入上下文（百炼《OpenAI 兼容 - Chat》文档
    "preserve_thinking" 行），与 DeepSeek 思考模式行为一致。
  * ``redacted_thinking`` block：当前作为不可解码思考占位符忽略——Qwen 上游
    无对应 wire 字段。
  * ``document`` / ``input_audio`` / ``video`` / ``video_url`` 多模态 block 不在
    本 converter 处理；首版只覆盖 text + image_url，其余类型作为 follow-up。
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


def messages_to_chat_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Anthropic 风格 ``messages`` → Qwen Chat Completions ``messages``。

    每条 Anthropic 消息可能展开为 1 条或多条 Chat Completions 消息（``tool_result``
    需要拆出独立 ``role:tool`` 消息）。Assistant message 上的 ``name`` 字段透传，
    ``thinking`` block 文本聚合为 ``reasoning_content`` 字段。
    """
    out: list[dict[str, Any]] = []
    for message in messages:
        if not isinstance(message, dict):
            continue
        raw_role = str(message.get(MSG_KEY_ROLE) or ROLE_USER)
        role = raw_role if raw_role in {ROLE_USER, ROLE_ASSISTANT, ROLE_SYSTEM} else ROLE_USER
        content = message.get(MSG_KEY_CONTENT)
        name = message.get(MSG_KEY_NAME)
        out.extend(
            _anthropic_message_to_openai(
                role=role,
                content=content,
                name=str(name) if isinstance(name, str) and name else None,
            )
        )
    return out


def tools_to_chat_tools(
    tools: list[dict[str, Any]] | None,
    *,
    tool_schema_policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH,
) -> list[dict[str, Any]] | None:
    """Anthropic ``tools`` → Qwen Chat Completions ``tools``。

    Anthropic 形态::

        {"name": "...", "description": "...", "input_schema": {...}}

    Qwen 形态（百炼《OpenAI 兼容 - Chat》文档 "tools" 行）::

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
    name: str | None,
) -> list[dict[str, Any]]:
    """单条 Anthropic message → 1+ 条 Qwen Chat Completions messages。

    空 list 或非 list/str 内容：返回 ``{"role": role, "content": ""}`` 占位，
    避免静默丢弃用户提供的轮次（多轮对话中上下文索引必须严格对齐）。
    """
    if isinstance(content, str):
        item: dict[str, Any] = {MSG_KEY_ROLE: role, MSG_KEY_CONTENT: content}
        _apply_assistant_extensions(item, role=role, name=name)
        return [item]
    if not isinstance(content, list) or not content:
        item = {MSG_KEY_ROLE: role, MSG_KEY_CONTENT: ""}
        _apply_assistant_extensions(item, role=role, name=name)
        return [item]

    text_parts: list[dict[str, Any]] = []
    image_parts: list[dict[str, Any]] = []
    reasoning_parts: list[str] = []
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
        elif block_type == _BLOCK_TYPE_THINKING and role == ROLE_ASSISTANT:
            reasoning_parts.append(str(block.get("thinking") or ""))
        # redacted_thinking / document 不进入 Qwen Chat Completions 输入。

    messages: list[dict[str, Any]] = []
    primary_content: Any = _build_primary_content(text_parts, image_parts, role)
    if (
        primary_content is not None
        or assistant_tool_calls
        or (role == ROLE_ASSISTANT and not tool_messages)
    ):
        item = {MSG_KEY_ROLE: role}
        item[MSG_KEY_CONTENT] = primary_content if primary_content is not None else ""
        if assistant_tool_calls:
            item[MSG_KEY_TOOL_CALLS] = assistant_tool_calls
            # OpenAI 规范：assistant tool_calls 时 content 允许为 ``null``。
            if not text_parts and not image_parts:
                item[MSG_KEY_CONTENT] = None
        _apply_assistant_extensions(
            item,
            role=role,
            name=name,
            reasoning_text="".join(reasoning_parts) if reasoning_parts else None,
        )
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
    * 含图像 -> 列表形态（``[{type:image_url,...}, {type:text,...}]``）
    * 全空且非 assistant -> ``None``（让上层决定是否要发出该 message）
    """
    if image_parts:
        # 多模态形态：将文本与图像合并为 content array。Qwen ``docs/OpenAI兼容-
        # Chat.md`` 图像输入示例中，image_url 与 text 同级排列，顺序无硬性
        # 要求；本仓库与 ``general_completions`` 保持 "text 先 / image 后"
        # 的稳定顺序，便于断言与排障。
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
    """Anthropic ``image`` block → Qwen Chat Completions ``image_url`` block。

    Anthropic source 类型：
      * ``{"type":"base64", "media_type":"image/jpeg", "data":"<b64>"}``
      * ``{"type":"url", "url":"https://..."}``

    Qwen / OpenAI Chat Completions wire 形态（百炼《OpenAI 兼容 - Chat》文档
    "图像输入" 示例）::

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


def _apply_assistant_extensions(
    item: dict[str, Any],
    *,
    role: str,
    name: str | None,
    reasoning_text: str | None = None,
) -> None:
    """在 assistant message 上附加 Qwen 专属字段（``name`` / ``reasoning_content``）。

    ``reasoning_content`` 与 ``content`` 同级；Qwen ``preserve_thinking=true``
    时上游会把历史 assistant 消息的 ``reasoning_content`` 拼入上下文。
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

    Chat Completions ``role:tool`` 消息的 ``content`` 必须为字符串
    （百炼《OpenAI 兼容 - Chat》文档 "Tool Message.content" 行明确 "工具函数的
    输出内容，必须为字符串。若工具返回结构化数据（如JSON），需将其序列化为
    字符串"），将 Anthropic 嵌套 block 列表打平为多行文本。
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
