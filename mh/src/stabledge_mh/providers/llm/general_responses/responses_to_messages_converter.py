"""Responses ``output`` / ``usage`` → Anthropic content blocks + ``LlmUsage``。

只做字段结构转换；HTTP / 异常处理由 ``llm_response_parser.py`` 与
``llm_adapter.py`` 负责。
"""

from __future__ import annotations

import json
from typing import Any

from stabledge_mh.domain.models.llm_result import LlmUsage
from stabledge_mh.services.cache_usage import cache_usage_from_payload

from .constants import (
    ANTHROPIC_CONTENT_TEXT,
    ANTHROPIC_CONTENT_THINKING,
    ANTHROPIC_CONTENT_TOOL_USE,
    OUTPUT_CONTENT_TYPE_REFUSAL,
    OUTPUT_CONTENT_TYPE_SUMMARY_TEXT,
    OUTPUT_CONTENT_TYPE_TEXT,
    OUTPUT_ITEM_TYPE_FUNCTION_CALL,
    OUTPUT_ITEM_TYPE_MESSAGE,
    OUTPUT_ITEM_TYPE_REASONING,
    RAW_USAGE_KEY_TOTAL_TOKENS,
)
from .field_mapping import first_int_by_alias, safe_int
from .usage_aliases import REASONING_TOKEN_ALIASES


def output_to_content_blocks(output: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Responses ``output`` 数组 → Anthropic 风格 content blocks 列表。

    生成顺序与 ``output`` 顺序一致，便于上游需要按时间轴定位 tool_use。

    支持的 item 类型：
      * ``message`` —— ``content[*].type == "output_text"`` 取出文本
                       ``content[*].type == "refusal"`` 取出拒答文本
      * ``function_call`` —— 映射为 ``tool_use``
      * ``reasoning`` —— 抽取 ``summary[*].text``，映射为 ``thinking``

    未识别的 item type（如 ``file_search_call``、``image_generation_call`` 等）
    会被保留在结果中以便上游审计，使用其原始 dict 透传。
    """
    blocks: list[dict[str, Any]] = []
    if not isinstance(output, list):
        return blocks

    for item in output:
        if not isinstance(item, dict):
            continue
        item_type = str(item.get("type") or "")
        if item_type == OUTPUT_ITEM_TYPE_MESSAGE:
            blocks.extend(_message_item_to_blocks(item))
        elif item_type == OUTPUT_ITEM_TYPE_FUNCTION_CALL:
            blocks.append(_function_call_to_tool_use(item))
        elif item_type == OUTPUT_ITEM_TYPE_REASONING:
            blocks.extend(_reasoning_item_to_blocks(item))
        else:
            # 透传未知 item，避免悄无声息丢失上游信号
            blocks.append({"type": f"responses:{item_type}", "raw": item})
    return blocks


def _message_item_to_blocks(item: dict[str, Any]) -> list[dict[str, Any]]:
    """Responses ``message`` output item → Anthropic ``text`` blocks 序列。"""
    blocks: list[dict[str, Any]] = []
    content = item.get("content")
    if not isinstance(content, list):
        return blocks
    for part in content:
        if not isinstance(part, dict):
            continue
        part_type = str(part.get("type") or "")
        if part_type == OUTPUT_CONTENT_TYPE_TEXT:
            text = part.get("text")
            if isinstance(text, str) and text:
                blocks.append({"type": ANTHROPIC_CONTENT_TEXT, "text": text})
        elif part_type == OUTPUT_CONTENT_TYPE_REFUSAL:
            refusal = part.get("refusal") or part.get("text") or ""
            if isinstance(refusal, str) and refusal:
                blocks.append({"type": ANTHROPIC_CONTENT_TEXT, "text": refusal})
    return blocks


def _function_call_to_tool_use(item: dict[str, Any]) -> dict[str, Any]:
    """Responses ``function_call`` → Anthropic ``tool_use`` block。

    ``arguments`` 在 Responses 中是 JSON 字符串，需要尝试解析为 dict；
    失败时使用 ``{"_raw": "<原始字符串>"}`` 保留诊断信息。
    """
    args_raw = item.get("arguments")
    if isinstance(args_raw, dict):
        input_obj: dict[str, Any] = args_raw
    elif isinstance(args_raw, str) and args_raw:
        try:
            parsed = json.loads(args_raw)
            input_obj = parsed if isinstance(parsed, dict) else {"_raw": args_raw}
        except json.JSONDecodeError:
            input_obj = {"_raw": args_raw}
    else:
        input_obj = {}

    return {
        "type": ANTHROPIC_CONTENT_TOOL_USE,
        "id": str(item.get("call_id") or item.get("id") or ""),
        "name": str(item.get("name") or ""),
        "input": input_obj,
    }


def _reasoning_item_to_blocks(item: dict[str, Any]) -> list[dict[str, Any]]:
    """Responses ``reasoning`` → Anthropic ``thinking`` block。

    Responses 的 reasoning 摘要位于 ``summary[*].text``（``type=="summary_text"``）。
    即使 summary 为空，也必须保留一个 thinking block，并携带 raw_response_item，
    因为文档要求 reasoning models 的 tool-call reasoning items 在下一轮随
    tool outputs 一起回传。
    """
    parts: list[str] = []
    summary = item.get("summary")
    if isinstance(summary, list):
        for part in summary:
            if not isinstance(part, dict):
                continue
            if str(part.get("type") or "") != OUTPUT_CONTENT_TYPE_SUMMARY_TEXT:
                continue
            text = part.get("text")
            if isinstance(text, str) and text:
                parts.append(text)
    return [
        {
            "type": ANTHROPIC_CONTENT_THINKING,
            "thinking": "\n".join(parts),
            "raw_response_item": _strip_server_generated_id(item),
        }
    ]


def _strip_server_generated_id(item: dict[str, Any]) -> dict[str, Any]:
    """Conversation docs 示例会删除 response.output item 的 ``id`` 后回传。"""
    out = dict(item)
    out.pop("id", None)
    if str(out.get("type") or "") == OUTPUT_ITEM_TYPE_REASONING:
        if out.get("content") is None:
            out["content"] = []
        out.setdefault("summary", [])
    return out


# ---------------------------------------------------------------------------
# Responses ``usage`` → ``LlmUsage``
# ---------------------------------------------------------------------------
def usage_to_llm_usage(usage: dict[str, Any] | None) -> LlmUsage:
    """Responses ``usage`` → ``LlmUsage``。

    Responses usage 形如::

        {
          "input_tokens": 12,
          "output_tokens": 34,
          "total_tokens": 46,
          "input_tokens_details": {
            "cached_tokens": 5,
            "cache_write_tokens": 4
          },
          "output_tokens_details": {"reasoning_tokens": 8}
        }

    ``total_tokens`` 不写入强类型字段（与 ``LlmUsage`` 现有约束一致），仅保留在
    ``raw_usage`` 中供上游审计。
    """
    if not isinstance(usage, dict):
        return LlmUsage()

    input_tokens = safe_int(usage.get("input_tokens"))
    output_tokens = safe_int(usage.get("output_tokens"))

    cache_usage = cache_usage_from_payload(usage)

    reasoning_tokens = 0
    output_details = usage.get("output_tokens_details")
    if isinstance(output_details, dict):
        reasoning_tokens = first_int_by_alias(output_details, REASONING_TOKEN_ALIASES)
    if reasoning_tokens == 0:
        reasoning_tokens = first_int_by_alias(usage, REASONING_TOKEN_ALIASES)

    raw_usage: dict[str, Any] = dict(usage)
    # 显式声明 total_tokens 仅保留在 raw_usage（不进强类型字段）
    if RAW_USAGE_KEY_TOTAL_TOKENS not in raw_usage and "total_tokens" in usage:
        raw_usage[RAW_USAGE_KEY_TOTAL_TOKENS] = usage["total_tokens"]

    return LlmUsage(
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cache_creation_input_tokens=cache_usage["cache_creation_input_tokens"],
        cache_read_input_tokens=cache_usage["cache_read_input_tokens"],
        reasoning_tokens=reasoning_tokens,
        raw_usage=raw_usage,
    )
