"""Anthropic Messages 语义 → ZAI Chat Completions wire payload。

只做"结构性"转换，不做 wire 字段过滤和默认值兜底（后者属于 builder）。
本模块严格保持纯函数。

ZAI 差异要点（参考智谱《对话补全》API 文档 ``ChatCompletionTextRequest`` /
``ChatThinking`` schema）：
  * Anthropic ``tool_use`` (assistant) → ``message.tool_calls[].function
    .{name,arguments}``（与 OpenAI Chat Completions 完全一致）。
  * Anthropic ``tool_result`` (user) → 独立的 ``{role:"tool", tool_call_id,
    content}`` 消息。
  * Assistant ``thinking`` block → 合并为 message 顶层 ``reasoning_content``
    字段（与 ``content`` 同级），用于 ZAI Preserved Thinking
    （智谱《对话补全》API 文档 ``ChatThinking.clear_thinking`` 行：
    ``clear_thinking=False`` 时上游会保留历史 turns 的 ``reasoning_content``
    并随上下文一同提供给模型）。
  * ``redacted_thinking`` block：当前作为不可解码思考占位符忽略 — ZAI 上游
    无对应 wire 字段。
  * **多模态拒绝**：首版**不支持**任何多模态 block；遇到 Anthropic
    ``image`` block 或 ZAI 风格 ``image_url`` / ``video_url`` / ``file_url``
    / ``input_audio`` 透传 block，会直接抛出 non-retryable validation error，
    避免剥离后伪成功或构造空 ``messages`` 请求。
"""

from __future__ import annotations

import json
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.providers.llm.tool_schema_explicit_type import apply_tool_schema_policy

from .constants import (
    CONTENT_TYPE_FILE_URL,
    CONTENT_TYPE_IMAGE_URL,
    CONTENT_TYPE_INPUT_AUDIO,
    CONTENT_TYPE_VIDEO_URL,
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

# 首版不支持的多模态 block type 集合；命中即明确拒绝。
_UNSUPPORTED_MULTIMODAL_BLOCK_TYPES: frozenset[str] = frozenset(
    {
        _BLOCK_TYPE_IMAGE,
        _BLOCK_TYPE_DOCUMENT,
        CONTENT_TYPE_IMAGE_URL,
        CONTENT_TYPE_VIDEO_URL,
        CONTENT_TYPE_FILE_URL,
        CONTENT_TYPE_INPUT_AUDIO,
    }
)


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
    audit: list[str] | None = None,
) -> list[dict[str, Any]]:
    """Anthropic 风格 ``messages`` → ZAI Chat Completions ``messages``。

    每条 Anthropic 消息可能展开为 1 条或多条 Chat Completions 消息（``tool_result``
    需要拆出独立 ``role:tool`` 消息）。Assistant message 上的 ``name`` 字段透传，
    ``thinking`` block 文本聚合为 ``reasoning_content`` 字段（用于 ZAI Preserved
    Thinking 的 ``clear_thinking=false`` 路径）。

    多模态 block（Anthropic ``image`` / ZAI 风格 ``image_url`` 等）不在首版范围，
    会被剥离并写入 ``audit`` 列表（如调用方提供）。
    """
    out: list[dict[str, Any]] = []
    audit_buffer: list[str] = audit if audit is not None else []
    for index, message in enumerate(messages):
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
                audit=audit_buffer,
                message_index=index,
            )
        )
    return out


def tools_to_chat_tools(
    tools: list[dict[str, Any]] | None,
    *,
    audit: list[str] | None = None,
    tool_schema_policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH,
) -> list[dict[str, Any]] | None:
    """Anthropic ``tools`` → ZAI Chat Completions ``tools``。

    Anthropic 形态::

        {"name": "...", "description": "...", "input_schema": {...}}

    ZAI 形态（智谱《对话补全》API 文档 ``FunctionToolSchema`` / ``FunctionObject``）::

        {"type": "function",
         "function": {"name": "...", "description": "...", "parameters": {...}}}

    ``None`` / 空列表 / 全部非 dict / 全部非 function -> 返回 ``None``。
    ZAI 文档还列出 ``web_search`` / ``retrieval`` / ``mcp`` 等 tool type，
    但它们不在首版范围内，必须剥离并写审计标签，不能伪装为空 function。
    ``tool_schema_policy`` 来自 ``model_config.tool_schema_policy``，默认 passthrough。
    """
    if not tools:
        return None
    out: list[dict[str, Any]] = []
    audit_buffer: list[str] = audit if audit is not None else []
    for tool in tools:
        if not isinstance(tool, dict):
            audit_buffer.append(f"tools (stripped: non-dict entry: {type(tool).__name__})")
            continue
        raw_type = tool.get(TOOL_KEY_TYPE)
        if raw_type is not None and str(raw_type).lower() != TOOL_TYPE_FUNCTION:
            audit_buffer.append(
                f"tools[type={str(raw_type)!r}] "
                "(stripped: not in ZAI first-version scope; only function tools are supported)"
            )
            continue
        fn_payload = tool.get(TOOL_KEY_FUNCTION)
        if isinstance(fn_payload, dict):
            name = fn_payload.get(FUNCTION_KEY_NAME)
            description = fn_payload.get(FUNCTION_KEY_DESCRIPTION)
            parameters = fn_payload.get(FUNCTION_KEY_PARAMETERS)
        else:
            name = tool.get(MSG_KEY_NAME)
            description = tool.get("description")
            parameters = tool.get("input_schema")
        parameters = (
            parameters if isinstance(parameters, dict) else {"type": "object", "properties": {}}
        )
        parameters = apply_tool_schema_policy(
            parameters, tool_name=str(name or ""), policy=tool_schema_policy
        )
        out.append(
            {
                TOOL_KEY_TYPE: TOOL_TYPE_FUNCTION,
                TOOL_KEY_FUNCTION: {
                    FUNCTION_KEY_NAME: str(name or ""),
                    FUNCTION_KEY_DESCRIPTION: str(description or ""),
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
    audit: list[str],
    message_index: int,
) -> list[dict[str, Any]]:
    """单条 Anthropic message → 1+ 条 ZAI Chat Completions messages。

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

    text_parts: list[str] = []
    reasoning_parts: list[str] = []
    assistant_tool_calls: list[dict[str, Any]] = []
    tool_messages: list[dict[str, Any]] = []

    for block in content:
        if not isinstance(block, dict):
            continue
        block_type = str(block.get("type") or "")
        if block_type == _BLOCK_TYPE_TEXT:
            text_parts.append(str(block.get("text") or ""))
        elif block_type == _BLOCK_TYPE_TOOL_USE and role == ROLE_ASSISTANT:
            assistant_tool_calls.append(_tool_use_to_openai(block))
        elif block_type == _BLOCK_TYPE_TOOL_RESULT:
            tool_messages.append(_tool_result_to_openai_message(block))
        elif block_type == _BLOCK_TYPE_THINKING and role == ROLE_ASSISTANT:
            reasoning_parts.append(str(block.get("thinking") or ""))
        elif block_type in _UNSUPPORTED_MULTIMODAL_BLOCK_TYPES:
            _raise_unsupported_multimodal_block(
                block_type=block_type,
                message_index=message_index,
                audit=audit,
            )
        # redacted_thinking / 其它未识别 block 不进入 ZAI Chat Completions 输入。

    messages: list[dict[str, Any]] = []
    primary_content = _build_primary_content(text_parts, role)
    if (
        primary_content is not None
        or assistant_tool_calls
        or (role == ROLE_ASSISTANT and not tool_messages)
    ):
        item = {MSG_KEY_ROLE: role}
        item[MSG_KEY_CONTENT] = primary_content if primary_content is not None else ""
        if assistant_tool_calls:
            item[MSG_KEY_TOOL_CALLS] = assistant_tool_calls
            # OpenAI 规范：assistant tool_calls 时 content 允许为 ``null``，
            # 智谱《对话补全》API 文档助手消息 schema 也明确 "当提供 tool_calls
            # 字段时, content 通常为空"。
            if not text_parts:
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


def _raise_unsupported_multimodal_block(
    *,
    block_type: str,
    message_index: int,
    audit: list[str],
) -> None:
    """首版多模态边界：拒绝整次请求，避免剥离后伪成功。"""
    audit_tag = (
        f"messages[{message_index}].content[type={block_type!r}] "
        "(rejected: multimodal blocks are not supported in ZAI first-version scope; "
        "only text / tool_use / tool_result / thinking are converted)"
    )
    audit.append(audit_tag)
    raise NonRetryableProviderException(
        message=(
            "zai messages request contains unsupported multimodal content block "
            f"{block_type!r}; first-version ZAI provider supports only text, "
            "tool_use, tool_result and thinking blocks"
        ),
        code=ErrorCodeEnum.VALIDATION_ERROR,
        upstream_error={
            "provider": "zai",
            "unsupported_block_type": block_type,
            "message_index": message_index,
            "audit": audit_tag,
        },
    )


def _build_primary_content(text_parts: list[str], role: str) -> Any:
    """组装 user/assistant message 主体 content。

    智谱《对话补全》API 文档 ``ChatCompletionTextRequest.messages`` 全部
    role 的 ``content`` 都定义为 ``string``；首版不引入 array 形态，所有
    text block 拼成单字符串发送。
    """
    if text_parts:
        if len(text_parts) == 1:
            return text_parts[0]
        return "\n".join(text_parts)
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
    """在 assistant message 上附加 ZAI 专属字段（``name`` / ``reasoning_content``）。

    ``reasoning_content`` 与 ``content`` 同级；ZAI ``thinking.clear_thinking=False``
    时上游会把历史 assistant 消息的 ``reasoning_content`` 拼入上下文
    （智谱《对话补全》API 文档 ``ChatThinking.clear_thinking`` 行：
    "保留历史 turns 的 reasoning_content 并随上下文一同提供给模型；若你希望
    启用 Preserved Thinking，必须在 messages 中完整、未修改、按原顺序透传
    历史 reasoning_content"）。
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

    智谱《对话补全》API 文档工具消息 schema 的 ``content`` 必须为 string；
    Anthropic 嵌套 block 列表会被打平为多行文本。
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
