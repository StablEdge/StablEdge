"""DeepSeek 内部字段映射表与小型纯函数。

只放稳定的映射表 + 不依赖业务上下文的小函数。任何含有 if / 条件分支的"流程性"
逻辑请放在 converter 文件，而不是这里。

DeepSeek 在 Anthropic ``tool_choice`` 映射上与 OpenAI 一致（参考
``docs/Completions/6.Tool Calls.md``）；``finish_reason`` 字面也沿用 OpenAI
集合（``stop`` / ``length`` / ``tool_calls`` / ``content_filter`` /
``insufficient_system_resource``）。
"""

from __future__ import annotations

from typing import Any

from .constants import (
    REASONING_EFFORT_HIGH,
    REASONING_EFFORT_MAX,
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
# DeepSeek ``docs/Completions/6.Tool Calls.md`` 完全沿用 OpenAI tool_choice 形态；
# 强制选择某 tool 时 ``{"type":"function","function":{"name":"..."}}``。
_ANTHROPIC_TOOL_CHOICE_TYPE_TO_DEEPSEEK: dict[str, str] = {
    "any": TOOL_CHOICE_REQUIRED,
    "auto": TOOL_CHOICE_AUTO,
    "none": TOOL_CHOICE_NONE,
    "required": TOOL_CHOICE_REQUIRED,
}


def map_tool_choice(
    value: str | dict[str, Any] | None,
) -> tuple[str | dict[str, Any] | None, str | None]:
    """将 Anthropic ``tool_choice`` 映射为 DeepSeek Chat Completions 形式。

    返回 ``(mapped_value, audit_tag)``：

      * ``None`` -> ``(None, None)``
      * 字符串 -> ``(原值, None)``（视为用户显式意图，调用方/上游自行校验）
      * ``{"type":"tool","name":"X"}`` -> ``({type:function, function:{name:X}}, None)``
      * ``{"type":"any|required|auto|none"}`` -> ``(对应字符串, None)``
      * **非 dict 非 str** 或 **未知 dict.type** -> ``("auto", "tool_choice (unknown_form: ...)")``

    DeepSeek 支持 OpenAI 全集（含 ``required``）；未知形态仍保守降级为 ``"auto"``
    保证上游能成功收到请求，但同时返回审计标签让 builder 写入 ``_ignored_fields``。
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
    mapped = _ANTHROPIC_TOOL_CHOICE_TYPE_TO_DEEPSEEK.get(c_type)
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
# DeepSeek 特有终止字面量：上游资源不足（DeepSeek《错误码》文档 500 章节、
# 部分场景下 finish_reason 形态）。映射为 Anthropic 风格 ``max_tokens``
# 失之于保守（不算 end_turn 也不算 refusal），让上层 retry 策略不被错误
# 引导（同 length 一样视为"模型未能完整输出"）。
FINISH_REASON_INSUFFICIENT_SYSTEM_RESOURCE = "insufficient_system_resource"

ANTHROPIC_STOP_REASON_END_TURN = "end_turn"
ANTHROPIC_STOP_REASON_MAX_TOKENS = "max_tokens"
ANTHROPIC_STOP_REASON_TOOL_USE = "tool_use"
ANTHROPIC_STOP_REASON_REFUSAL = "refusal"

_FINISH_REASON_TO_STOP_REASON: dict[str, str] = {
    FINISH_REASON_STOP: ANTHROPIC_STOP_REASON_END_TURN,
    FINISH_REASON_LENGTH: ANTHROPIC_STOP_REASON_MAX_TOKENS,
    FINISH_REASON_TOOL_CALLS: ANTHROPIC_STOP_REASON_TOOL_USE,
    FINISH_REASON_CONTENT_FILTER: ANTHROPIC_STOP_REASON_REFUSAL,
    FINISH_REASON_INSUFFICIENT_SYSTEM_RESOURCE: ANTHROPIC_STOP_REASON_MAX_TOKENS,
}


def map_finish_reason(finish_reason: str | None) -> str | None:
    """``finish_reason`` 字面量 → Anthropic ``stop_reason``。

    未知值原样返回，调用方决定如何展示（保留诊断价值）。``None`` 直透。
    """
    if finish_reason is None:
        return None
    return _FINISH_REASON_TO_STOP_REASON.get(str(finish_reason), str(finish_reason))


# ---------------------------------------------------------------------------
# DeepSeek ``reasoning_effort`` 规范化（``docs/Completions/1.Thinking Mode.md``）
# ---------------------------------------------------------------------------
# 文档明确：``low`` / ``medium`` -> ``high``，``xhigh`` -> ``max``，其余直透 high/max。
# 该映射在 builder 与单测中复用，避免 if/elif 散落在 builder。
_REASONING_EFFORT_NORMALIZE: dict[str, str] = {
    "low": REASONING_EFFORT_HIGH,
    "medium": REASONING_EFFORT_HIGH,
    "high": REASONING_EFFORT_HIGH,
    "xhigh": REASONING_EFFORT_MAX,
    "max": REASONING_EFFORT_MAX,
}


def normalize_reasoning_effort(value: Any) -> tuple[str | None, str | None]:
    """``LlmRequest.reasoning_effort`` → DeepSeek ``reasoning_effort``。

    返回 ``(normalized_value, audit_tag)``：

      * ``None`` / 非 str / 空字符串 -> ``(None, None)`` 或带审计标签
      * 合法字面量按映射表归一为 ``high`` / ``max``
      * 未知字面量保守归一为 ``high`` + 审计
    """
    if value is None:
        return None, None
    if not isinstance(value, str) or not value:
        return None, f"reasoning_effort (invalid_value: {value!r})"
    lowered = value.strip().lower()
    mapped = _REASONING_EFFORT_NORMALIZE.get(lowered)
    if mapped is None:
        return REASONING_EFFORT_HIGH, f"reasoning_effort (unknown: {value!r} → high)"
    return mapped, None


def effort_from_thinking_budget(budget_tokens: int) -> str:
    """从 Anthropic ``thinking.budget_tokens`` 推导 DeepSeek ``reasoning_effort``。

    文档没有给出官方 budget→effort 阈值；本仓库与 ``general_responses`` 同形：
    ``budget_tokens >= 8192`` 视为 ``max``，否则 ``high``。保守阈值让多数轮次
    仍走 ``high``，避免无谓的 max 推理成本。
    """
    if budget_tokens >= 8192:
        return REASONING_EFFORT_MAX
    return REASONING_EFFORT_HIGH


# ---------------------------------------------------------------------------
# Usage 字段名（Chat Completions wire format）
# ---------------------------------------------------------------------------
USAGE_KEY_PROMPT_TOKENS = "prompt_tokens"
USAGE_KEY_COMPLETION_TOKENS = "completion_tokens"
USAGE_KEY_TOTAL_TOKENS = "total_tokens"
USAGE_KEY_PROMPT_TOKENS_DETAILS = "prompt_tokens_details"
USAGE_KEY_COMPLETION_TOKENS_DETAILS = "completion_tokens_details"
USAGE_KEY_CACHED_TOKENS = "cached_tokens"
USAGE_KEY_CACHE_READ_INPUT_TOKENS = "cache_read_input_tokens"
USAGE_KEY_REASONING_TOKENS = "reasoning_tokens"

# Re-export DeepSeek 专属 KV Cache usage 键，保持外部 import 路径稳定。
from .usage_aliases import (  # noqa: E402, F401
    DEEPSEEK_USAGE_KEY_PROMPT_CACHE_HIT_TOKENS,
    DEEPSEEK_USAGE_KEY_PROMPT_CACHE_MISS_TOKENS,
    REASONING_TOKEN_ALIASES,
)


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

# DeepSeek 视觉模型允许 user image；adapter 仍拒绝 assistant image 以及
# document / video。集合保留 image，让 adapter 能按 role 做精确校验。
UNSUPPORTED_MULTIMODAL_BLOCK_TYPES: frozenset[str] = frozenset(
    {
        ANTHROPIC_CONTENT_IMAGE,
        ANTHROPIC_CONTENT_DOCUMENT,
        ANTHROPIC_CONTENT_VIDEO,
    }
)
