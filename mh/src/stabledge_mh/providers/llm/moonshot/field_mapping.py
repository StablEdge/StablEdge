"""Moonshot 内部字段映射表与小型纯函数。

只放稳定的映射表 + 不依赖业务上下文的小函数。任何含有 if / 条件分支的"流程性"
逻辑请放在 converter 文件，而不是这里。

Moonshot 在 Anthropic ``tool_choice`` 映射上与 OpenAI 一致（参考
Moonshot《Tool Use》文档）；``finish_reason`` 字面也沿用 OpenAI 集合
（``stop`` / ``length`` / ``tool_calls``）。
"""

from __future__ import annotations

from typing import Any

from .constants import (
    TOOL_CHOICE_AUTO,
    TOOL_CHOICE_NONE,
    TOOL_CHOICE_REQUIRED,
    TOOL_KEY_FUNCTION,
    TOOL_KEY_TYPE,
    TOOL_TYPE_FUNCTION,
)

# ---------------------------------------------------------------------------
# Anthropic ``tool_choice`` → Chat Completions ``tool_choice``
# ---------------------------------------------------------------------------
# Moonshot《Tool Use》文档完全沿用 OpenAI tool_choice 形态；
# 强制选择某 tool 时 ``{"type":"function","function":{"name":"..."}}``。
_ANTHROPIC_TOOL_CHOICE_TYPE_TO_MOONSHOT: dict[str, str] = {
    "any": TOOL_CHOICE_REQUIRED,
    "auto": TOOL_CHOICE_AUTO,
    "none": TOOL_CHOICE_NONE,
    "required": TOOL_CHOICE_REQUIRED,
}


def map_tool_choice(
    value: str | dict[str, Any] | None,
) -> tuple[str | dict[str, Any] | None, str | None]:
    """将 Anthropic ``tool_choice`` 映射为 Moonshot Chat Completions 形式。

    返回 ``(mapped_value, audit_tag)``：

      * ``None`` -> ``(None, None)``
      * 字符串 -> ``(原值, None)``（视为用户显式意图，调用方/上游自行校验）
      * ``{"type":"tool","name":"X"}`` -> ``({type:function, function:{name:X}}, None)``
      * ``{"type":"any|required|auto|none"}`` -> ``(对应字符串, None)``
      * **非 dict 非 str** 或 **未知 dict.type** -> ``("auto", "tool_choice (unknown_form: ...)")``

    Moonshot 支持 OpenAI 全集（含 ``required``），无需像旧 converter 那样拒绝
    required tool_choice；未知形态仍保守降级为 ``"auto"`` 保证上游能成功收到
    请求，但同时返回审计标签让 builder 写入 ``_ignored_fields``。
    """
    if value is None:
        return None, None
    if isinstance(value, str):
        return value, None
    if not isinstance(value, dict):
        return TOOL_CHOICE_AUTO, f"tool_choice (unknown_form: {type(value).__name__})"

    c_type = str(value.get("type") or "")
    if c_type == "tool":
        name = str(value.get("name") or "")
        return {TOOL_KEY_TYPE: TOOL_TYPE_FUNCTION, TOOL_KEY_FUNCTION: {"name": name}}, None
    mapped = _ANTHROPIC_TOOL_CHOICE_TYPE_TO_MOONSHOT.get(c_type)
    if mapped is not None:
        return mapped, None
    return TOOL_CHOICE_AUTO, f"tool_choice (unknown_form: type={c_type or 'missing'!r})"


# ---------------------------------------------------------------------------
# Chat Completions ``finish_reason`` → Anthropic ``stop_reason``
# ---------------------------------------------------------------------------
FINISH_REASON_STOP = "stop"
FINISH_REASON_LENGTH = "length"
FINISH_REASON_TOOL_CALLS = "tool_calls"
FINISH_REASON_CONTENT_FILTER = "content_filter"

ANTHROPIC_STOP_REASON_END_TURN = "end_turn"
ANTHROPIC_STOP_REASON_MAX_TOKENS = "max_tokens"
ANTHROPIC_STOP_REASON_TOOL_USE = "tool_use"
ANTHROPIC_STOP_REASON_REFUSAL = "refusal"

_FINISH_REASON_TO_STOP_REASON: dict[str, str] = {
    FINISH_REASON_STOP: ANTHROPIC_STOP_REASON_END_TURN,
    FINISH_REASON_LENGTH: ANTHROPIC_STOP_REASON_MAX_TOKENS,
    FINISH_REASON_TOOL_CALLS: ANTHROPIC_STOP_REASON_TOOL_USE,
    FINISH_REASON_CONTENT_FILTER: ANTHROPIC_STOP_REASON_REFUSAL,
}


def map_finish_reason(finish_reason: str | None) -> str | None:
    """``finish_reason`` 字面量 → Anthropic ``stop_reason``。

    未知值原样返回，调用方决定如何展示（保留诊断价值）。``None`` 直透。
    """
    if finish_reason is None:
        return None
    return _FINISH_REASON_TO_STOP_REASON.get(str(finish_reason), str(finish_reason))


# ---------------------------------------------------------------------------
# Usage 字段名（Chat Completions wire format；Moonshot ``cached_tokens`` 也兼容）
# ---------------------------------------------------------------------------
USAGE_KEY_PROMPT_TOKENS = "prompt_tokens"
USAGE_KEY_COMPLETION_TOKENS = "completion_tokens"
USAGE_KEY_TOTAL_TOKENS = "total_tokens"
USAGE_KEY_PROMPT_TOKENS_DETAILS = "prompt_tokens_details"
USAGE_KEY_COMPLETION_TOKENS_DETAILS = "completion_tokens_details"
USAGE_KEY_CACHED_TOKENS = "cached_tokens"
USAGE_KEY_CACHE_READ_INPUT_TOKENS = "cache_read_input_tokens"
USAGE_KEY_REASONING_TOKENS = "reasoning_tokens"

# ``REASONING_TOKEN_ALIASES`` 已迁出到 ``usage_aliases.py``，本处仅作 re-export。
from .usage_aliases import REASONING_TOKEN_ALIASES  # noqa: E402, F401


def first_int_by_alias(payload: dict[str, Any], aliases: tuple[str, ...]) -> int:
    """按别名顺序取第一个可解析为 ``int`` 的值，否则返回 0。"""
    for key in aliases:
        if key not in payload:
            continue
        try:
            return int(payload[key])
        except (TypeError, ValueError):
            continue
    return 0


def safe_int(value: Any, fallback: int = 0) -> int:
    """``int(...)`` 包装，异常时返回 ``fallback``。"""
    if value is None:
        return fallback
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


# ---------------------------------------------------------------------------
# Anthropic content block 类型（converter 还原 LlmResult content 时使用）
# ---------------------------------------------------------------------------
ANTHROPIC_CONTENT_TEXT = "text"
ANTHROPIC_CONTENT_THINKING = "thinking"
ANTHROPIC_CONTENT_TOOL_USE = "tool_use"
ANTHROPIC_CONTENT_TOOL_RESULT = "tool_result"
ANTHROPIC_CONTENT_IMAGE = "image"
ANTHROPIC_CONTENT_DOCUMENT = "document"
ANTHROPIC_CONTENT_VIDEO = "video"

# Moonshot 首版不支持的多模态 block 类型集合。MoonshotLlmAdapter 入口预检
# ``LlmRequest.messages``，命中即抛 ``NonRetryableProviderException``。
UNSUPPORTED_MULTIMODAL_BLOCK_TYPES: frozenset[str] = frozenset(
    {
        ANTHROPIC_CONTENT_IMAGE,
        ANTHROPIC_CONTENT_DOCUMENT,
        ANTHROPIC_CONTENT_VIDEO,
    }
)
