"""Anthropic ``tool_use`` / ``tool_result`` / ``thinking`` → Responses 顶层 input item。

从 ``messages_to_responses_converter.py`` 拆出，专注工具调用 / 推理上下文转换：
  * ``tool_use`` → ``function_call`` input item（``arguments`` 必为 JSON 字符串）
  * ``tool_result`` → ``function_call_output`` input item（content 扁平化为字符串）
  * ``thinking`` → ``reasoning`` 顶层 item（reasoning models 多轮 tool-call 必需）
  * ``_strip_server_generated_id`` 移除回传时不应携带的 server-generated ``id``
"""

from __future__ import annotations

import json
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException

from .constants import (
    INPUT_ITEM_TYPE_FUNCTION_CALL,
    INPUT_ITEM_TYPE_FUNCTION_CALL_OUTPUT,
    OUTPUT_CONTENT_TYPE_SUMMARY_TEXT,
    OUTPUT_ITEM_TYPE_REASONING,
)


def tool_use_to_input_item(block: dict[str, Any]) -> dict[str, Any]:
    """Anthropic ``tool_use`` block → Responses ``function_call`` input item。

    ``arguments`` 必须是 JSON 字符串（Responses API 约束）。
    """
    raw_input = block.get("input")
    if not isinstance(raw_input, dict):
        raise ValidationException(
            "tool_use block requires object input",
            code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
            status_code=422,
        )
    return {
        "type": INPUT_ITEM_TYPE_FUNCTION_CALL,
        "call_id": str(block.get("id") or ""),
        "name": str(block.get("name") or ""),
        "arguments": json.dumps(raw_input, ensure_ascii=False),
    }


def tool_result_to_input_item(block: dict[str, Any]) -> dict[str, Any]:
    """Anthropic ``tool_result`` block → Responses ``function_call_output`` input item。

    Anthropic ``tool_result.content`` 可能是字符串或 content blocks 数组；
    本函数会把它扁平化为 Responses 期望的字符串。
    """
    raw_content = block.get("content")
    output_text: str
    if isinstance(raw_content, str):
        output_text = raw_content
    elif isinstance(raw_content, list):
        parts: list[str] = []
        for c in raw_content:
            if isinstance(c, dict) and str(c.get("type") or "") == "text":
                parts.append(str(c.get("text") or ""))
        output_text = "\n".join(parts)
    else:
        output_text = str(raw_content or "")

    return {
        "type": INPUT_ITEM_TYPE_FUNCTION_CALL_OUTPUT,
        "call_id": str(block.get("tool_use_id") or block.get("call_id") or ""),
        "output": output_text,
    }


def thinking_block_to_reasoning_item(block: dict[str, Any]) -> dict[str, Any]:
    """Anthropic ``thinking`` 历史块 → Responses 顶层 ``reasoning`` item。

    文档要求 reasoning models 的 tool-call reasoning items 随 tool outputs 回传。
    解析响应时会把原始 item 放在 ``raw_response_item``，这里优先原样回传。
    """
    raw = block.get("raw_response_item")
    if isinstance(raw, dict) and str(raw.get("type") or "") == OUTPUT_ITEM_TYPE_REASONING:
        return _strip_server_generated_id(raw)
    thinking_text = str(block.get("thinking") or block.get("text") or "")
    summary = []
    if thinking_text:
        summary.append({"type": OUTPUT_CONTENT_TYPE_SUMMARY_TEXT, "text": thinking_text})
    return {"type": OUTPUT_ITEM_TYPE_REASONING, "content": [], "summary": summary}


def _strip_server_generated_id(item: dict[str, Any]) -> dict[str, Any]:
    """Conversation docs 示例会删除 response.output item 的 ``id`` 后回传。"""
    out = dict(item)
    out.pop("id", None)
    if str(out.get("type") or "") == OUTPUT_ITEM_TYPE_REASONING:
        if out.get("content") is None:
            out["content"] = []
        out.setdefault("summary", [])
    return out
