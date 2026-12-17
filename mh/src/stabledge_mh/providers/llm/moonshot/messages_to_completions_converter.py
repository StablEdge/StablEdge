"""Anthropic Messages 语义 → Moonshot Chat Completions wire payload。

只做"结构性"转换，不做 wire 字段过滤和默认值兜底（后者属于 builder）。
本模块严格保持纯函数；输入 Anthropic 风格 ``messages`` / ``tools`` 等,
输出符合 ``docs/6.Chat`` 的 Moonshot Chat Completions 形态。

Moonshot 差异要点（参考 ``docs/2/4/5/6/8``）：
  * Assistant 的 ``thinking`` block → 合并为 message 顶层 ``reasoning_content``
    字段（与 ``content`` 同级，Moonshot《Thinking Model》文档 "Preserved Thinking"）。
    当 builder 默认 ``thinking.keep="all"`` 时上游会校验历史 assistant
    tool-call 消息必须携带 ``reasoning_content``，否则 400
    ``thinking is enabled but reasoning_content is missing in assistant tool
    call message at index N``（2026-05 真实环境验证）。
  * ``tool_use`` (assistant) → ``message.tool_calls[].function.{name,arguments}``
  * ``tool_result`` (user) → 独立的 ``{role:"tool", tool_call_id, content}`` 消息
  * Assistant message 中保留 ``name`` / ``partial`` 透传（Partial Mode）
  * user ``image`` block → Moonshot ``image_url`` Base64 data URL；
    ``document`` / ``video`` 仍由 adapter 入口拒绝
  * ``redacted_thinking`` block：当前作为不可解码思考占位符忽略——Moonshot 上游
    不支持 Anthropic 风格 ``redacted_thinking`` wire 表示。若未来支持，本模块
    应当扩展 ``_extract_reasoning_text`` 中的识别逻辑。
"""

from __future__ import annotations

import json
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
    MSG_KEY_PARTIAL,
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
# document / video 仍由 adapter 入口拒绝。
# redacted_thinking 当前忽略（Moonshot 无对应 wire 字段）。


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
    """Anthropic 风格 ``messages`` → Moonshot Chat Completions ``messages``。

    每条 Anthropic 消息可能展开为 1 条或多条 Chat Completions 消息（``tool_result``
    需要拆出独立 ``role:tool`` 消息）。Assistant message 上的 ``partial`` /
    ``name`` 字段透传（Moonshot Partial Mode）。
    """
    out: list[dict[str, Any]] = []
    last_assistant_index = _last_assistant_index(messages)
    for idx, message in enumerate(messages):
        if not isinstance(message, dict):
            continue
        raw_role = str(message.get(MSG_KEY_ROLE) or ROLE_USER)
        role = raw_role if raw_role in {ROLE_USER, ROLE_ASSISTANT, ROLE_SYSTEM} else ROLE_USER
        content = message.get(MSG_KEY_CONTENT)
        # Partial 仅允许出现在最后一条 assistant message 上；其他位置丢弃，避免
        # 上游报错或语义错乱（docs/5.Partial Mode.md）。
        allow_partial = (
            role == ROLE_ASSISTANT
            and idx == last_assistant_index
            and bool(message.get(MSG_KEY_PARTIAL))
        )
        name = message.get(MSG_KEY_NAME)
        out.extend(
            _anthropic_message_to_openai(
                role=role,
                content=content,
                partial=allow_partial,
                name=str(name) if isinstance(name, str) and name else None,
            )
        )
    return out


def tools_to_chat_tools(
    tools: list[dict[str, Any]] | None,
    *,
    tool_schema_policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH,
) -> list[dict[str, Any]] | None:
    """Anthropic ``tools`` → Moonshot Chat Completions ``tools``。

    Anthropic 形态::

        {"name": "...", "description": "...", "input_schema": {...}, "strict": true|false}

    Moonshot 形态::

        {"type": "function",
         "function": {"name": "...", "description": "...",
                      "parameters": {...}, "strict": true|false}}

    Moonshot ``function.strict`` 默认 ``true``，若 Anthropic 输入显式给了
    ``strict`` 字段则透传；否则不写入（让上游用默认）。

    ``tool_schema_policy`` 来自 ``model_config.tool_schema_policy``（经
    ``RelayContext`` 传入）：``passthrough`` 与改动前一致；``explicit_type``
    在根组合展平之后再跑 ``make_property_types_explicit``。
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
def _last_assistant_index(messages: list[dict[str, Any]]) -> int:
    for idx in range(len(messages) - 1, -1, -1):
        message = messages[idx]
        if isinstance(message, dict) and str(message.get(MSG_KEY_ROLE) or "") == ROLE_ASSISTANT:
            return idx
    return -1


def _anthropic_message_to_openai(
    *,
    role: str,
    content: Any,
    partial: bool,
    name: str | None,
) -> list[dict[str, Any]]:
    """单条 Anthropic message → 1+ 条 Moonshot Chat Completions messages。

    空 list 或非 list/str 内容：返回 ``{"role": role, "content": ""}`` 占位，
    避免静默丢弃用户提供的轮次（多轮对话中上下文索引必须严格对齐）。
    """
    if isinstance(content, str):
        item: dict[str, Any] = {MSG_KEY_ROLE: role, MSG_KEY_CONTENT: content}
        _apply_assistant_extensions(item, role=role, partial=partial, name=name)
        return [item]
    if not isinstance(content, list) or not content:
        item = {MSG_KEY_ROLE: role, MSG_KEY_CONTENT: ""}
        _apply_assistant_extensions(item, role=role, partial=partial, name=name)
        return [item]

    primary_parts: list[dict[str, Any]] = []
    has_image = False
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
            reasoning_parts.append(str(block.get("thinking") or ""))

    messages: list[dict[str, Any]] = []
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
            partial=partial,
            name=name,
            reasoning_text="".join(reasoning_parts) if reasoning_parts else None,
        )
        messages.append(item)
    messages.extend(tool_messages)
    return messages


def _build_primary_content(
    parts: list[dict[str, Any]],
    role: str,
    *,
    preserve_parts: bool = False,
) -> Any:
    """组装 message content；含图片时保留有序 part 数组。"""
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
    partial: bool,
    name: str | None,
    reasoning_text: str | None = None,
) -> None:
    """在 assistant message 上附加 Moonshot 专属字段（``partial`` / ``name`` /
    ``reasoning_content``）。

    ``reasoning_content`` 与 ``content`` 同级；当 builder 默认开启
    ``thinking.keep="all"``（Moonshot《Thinking Model》文档 Preserved Thinking），
    历史 assistant 消息（尤其是含 ``tool_calls`` 的轮次）若缺失
    ``reasoning_content`` 上游会返回 400 ``invalid_request_error``。
    本函数确保从 Anthropic ``thinking`` block 抽取的 reasoning 文本被回填。
    """
    if role != ROLE_ASSISTANT:
        return
    if partial:
        item[MSG_KEY_PARTIAL] = True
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
