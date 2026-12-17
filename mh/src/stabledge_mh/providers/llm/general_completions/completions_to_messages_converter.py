"""OpenAI Chat Completions response → Anthropic Messages-shaped content blocks。

只做"结构性"转换；usage / metadata 字段抽取属于 parser。

转换映射要点：
  * ``choices[0].message.content`` (str | list) → ``{"type":"text", "text":"..."}``
  * ``choices[0].message.reasoning_content`` (vendor extension) → ``{"type":"thinking", "thinking":"..."}``
  * ``choices[0].message.tool_calls`` → ``{"type":"tool_use", "id":..., "name":..., "input":{...}}``
  * ``choices[0].message.refusal`` → 文本 block + stop_reason 由 parser 推为 refusal
"""

from __future__ import annotations

import json
from typing import Any

from stabledge_mh.domain.models.llm_result import LlmUsage
from stabledge_mh.services.cache_usage import cache_usage_from_payload

from .constants import (
    FUNCTION_KEY_ARGUMENTS,
    FUNCTION_KEY_NAME,
    MSG_KEY_CONTENT,
    MSG_KEY_REASONING_CONTENT,
    MSG_KEY_REFUSAL,
    MSG_KEY_TOOL_CALLS,
    TOOL_CALL_KEY_FUNCTION,
    TOOL_CALL_KEY_ID,
)
from .field_mapping import (
    ANTHROPIC_CONTENT_TEXT,
    ANTHROPIC_CONTENT_THINKING,
    ANTHROPIC_CONTENT_TOOL_USE,
    USAGE_KEY_CACHED_TOKENS,
    USAGE_KEY_COMPLETION_TOKENS,
    USAGE_KEY_COMPLETION_TOKENS_DETAILS,
    USAGE_KEY_PROMPT_TOKENS,
    USAGE_KEY_PROMPT_TOKENS_DETAILS,
    first_int_by_alias,
    safe_int,
)
from .usage_aliases import REASONING_TOKEN_ALIASES


def message_to_content_blocks(message: dict[str, Any]) -> list[dict[str, Any]]:
    """单条 ``choices[].message`` → Anthropic 风格 content blocks 列表。

    顺序约定（与 ``general_responses/responses_to_messages_converter`` 对齐）：
      1. ``thinking`` block（如有 reasoning_content）
      2. ``text`` block（content / refusal 文本）
      3. ``tool_use`` block（按 tool_calls 顺序）
    """
    blocks: list[dict[str, Any]] = []

    reasoning_text = _reasoning_content_text(message)
    if reasoning_text:
        blocks.append({"type": ANTHROPIC_CONTENT_THINKING, "thinking": reasoning_text})

    text = _content_to_text(message.get(MSG_KEY_CONTENT))
    refusal_text = message.get(MSG_KEY_REFUSAL)
    if isinstance(refusal_text, str) and refusal_text and not text:
        text = refusal_text
    if text:
        blocks.append({"type": ANTHROPIC_CONTENT_TEXT, "text": text})

    tool_calls = message.get(MSG_KEY_TOOL_CALLS)
    if isinstance(tool_calls, list):
        for item in tool_calls:
            if isinstance(item, dict):
                blocks.append(_tool_call_to_anthropic(item))

    return blocks


def usage_to_llm_usage(payload: Any, *, extended_cache: bool = False) -> LlmUsage:
    """Chat Completions ``usage`` → ``LlmUsage``。

    OpenAI Chat Completions ``usage`` 形如::

        {
          "prompt_tokens": 12,
          "completion_tokens": 34,
          "total_tokens": 46,
          "prompt_tokens_details": {"cached_tokens": 5},
          "completion_tokens_details": {"reasoning_tokens": 8}
        }

    映射规则：
      * ``prompt_tokens`` → ``input_tokens``
      * ``completion_tokens`` → ``output_tokens``
      * ``prompt_tokens_details.cached_tokens`` → ``cache_read_input_tokens``
      * ``completion_tokens_details.reasoning_tokens`` （或别名）→ ``reasoning_tokens``

    ``extended_cache`` (wire rule ``usage_cache_fields: extended``): cache read
    and write counts are taken from every known shape
    (:func:`cache_usage_from_payload`), not only ``prompt_tokens_details``.
    """
    if not isinstance(payload, dict):
        return LlmUsage()

    input_tokens = safe_int(payload.get(USAGE_KEY_PROMPT_TOKENS))
    output_tokens = safe_int(payload.get(USAGE_KEY_COMPLETION_TOKENS))

    cache_read = 0
    input_details = payload.get(USAGE_KEY_PROMPT_TOKENS_DETAILS)
    if isinstance(input_details, dict):
        cache_read = safe_int(input_details.get(USAGE_KEY_CACHED_TOKENS))

    reasoning_tokens = 0
    completion_details = payload.get(USAGE_KEY_COMPLETION_TOKENS_DETAILS)
    if isinstance(completion_details, dict):
        reasoning_tokens = first_int_by_alias(completion_details, REASONING_TOKEN_ALIASES)
    if reasoning_tokens == 0:
        # 兼容 ZAI / Moonshot 等把 reasoning_tokens 直接放在 usage 顶层的 vendor。
        reasoning_tokens = first_int_by_alias(payload, REASONING_TOKEN_ALIASES)

    cache_creation = 0
    if extended_cache:
        axes = cache_usage_from_payload(payload)
        cache_read = axes["cache_read_input_tokens"] or cache_read
        cache_creation = axes["cache_creation_input_tokens"]

    return LlmUsage(
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cache_creation_input_tokens=cache_creation,
        cache_read_input_tokens=cache_read,
        reasoning_tokens=reasoning_tokens,
        raw_usage=payload,
    )


# ---------------------------------------------------------------------------
# 内部 helpers
# ---------------------------------------------------------------------------
def _reasoning_content_text(payload: dict[str, Any]) -> str:
    """从 message / delta payload 中提取 reasoning 文本。

    兼容 OpenAI / Z.AI / Moonshot 等：``reasoning_content`` 与裸 ``reasoning`` 字段。
    """
    for key in (MSG_KEY_REASONING_CONTENT, "reasoning"):
        value = payload.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def _content_to_text(value: Any) -> str:
    """``message.content`` (str | list) → 平铺文本。

    OpenAI Chat Completions 标准下 ``message.content`` 通常是字符串；少数 vendor
    会返回类似 ``[{"type":"text", "text":"..."}]`` 的 array 形态，本函数兼容两者。
    """
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts: list[str] = []
        for item in value:
            if isinstance(item, dict):
                if item.get("type") in {"text", "output_text"}:
                    parts.append(str(item.get("text") or ""))
            elif item is not None:
                parts.append(str(item))
        return "".join(parts)
    return ""


def _tool_call_to_anthropic(item: dict[str, Any]) -> dict[str, Any]:
    """``tool_calls[]`` 元素 → Anthropic ``tool_use`` block。

    上游 ``function.arguments`` 标准是 JSON 字符串；当解析失败或非 dict 时，
    本函数会把原始字符串挂到 ``_raw_arguments`` 字段（非 Anthropic 标准字段，
    带下划线前缀避免与正式字段冲突），方便排障与后续 reissue。``input`` 仍然
    返回空 dict，下游 Anthropic 客户端可安全消费。
    """
    fn = (
        item.get(TOOL_CALL_KEY_FUNCTION)
        if isinstance(item.get(TOOL_CALL_KEY_FUNCTION), dict)
        else {}
    )
    raw_args = fn.get(FUNCTION_KEY_ARGUMENTS) if isinstance(fn, dict) else None
    parsed_args: dict[str, Any] = {}
    parse_failed = False
    if isinstance(raw_args, str) and raw_args:
        try:
            loaded = json.loads(raw_args)
            if isinstance(loaded, dict):
                parsed_args = loaded
            else:
                parse_failed = True
        except json.JSONDecodeError:
            parse_failed = True
    block: dict[str, Any] = {
        "type": ANTHROPIC_CONTENT_TOOL_USE,
        "id": str(item.get(TOOL_CALL_KEY_ID) or ""),
        "name": str(fn.get(FUNCTION_KEY_NAME) or "") if isinstance(fn, dict) else "",
        "input": parsed_args,
    }
    if parse_failed and isinstance(raw_args, str):
        block["_raw_arguments"] = raw_args
    return block
