"""ZAI 内部字段映射表与小型纯函数。

只放稳定的映射表 + 不依赖业务上下文的小函数。任何含有 if / 条件分支的"流程性"
逻辑请放在 converter / extra_fields 文件，而不是这里。

私有常量（usage 字段、finish_reason 字面量、Anthropic stop_reason 名等）集中
在此模块声明，避免污染 ``constants.py``。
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
# Anthropic ``tool_choice`` → ZAI / OpenAI Chat Completions ``tool_choice``
# ---------------------------------------------------------------------------
# 智谱《对话补全》API 文档 "tool_choice" 行明确 "默认 auto 且仅支持 auto"。
# 这里仍保留与 OpenAI Chat Completions 等价的字面量映射；非 ``auto`` 的输入
# 会在 ``extra_fields.resolve_zai_tool_choice`` 中被强制降级为 ``auto`` 并写
# 审计标签，让请求可成功执行而不被上游 400。
_ANTHROPIC_TOOL_CHOICE_TYPE_TO_OPENAI: dict[str, str] = {
    "any": TOOL_CHOICE_REQUIRED,
    "auto": TOOL_CHOICE_AUTO,
    "none": TOOL_CHOICE_NONE,
    "required": TOOL_CHOICE_REQUIRED,
}


def map_tool_choice(
    value: str | dict[str, Any] | None,
) -> tuple[str | dict[str, Any] | None, str | None]:
    """将 Anthropic ``tool_choice`` 映射为 Chat Completions 形式。

    返回 ``(mapped_value, audit_tag)``：
      * ``None`` -> ``(None, None)``
      * 字符串 -> ``(原值, None)``（视为用户显式意图，由后续 ZAI 兼容性降级处理）
      * ``{"type":"tool","name":"X"}`` -> ``({type:function, function:{name:X}}, None)``
      * ``{"type":"any|required|auto|none"}`` -> ``(对应字符串, None)``
      * **非 dict 非 str** 或 **未知 dict.type** -> ``("auto", "tool_choice (unknown_form: ...)")``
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
    mapped = _ANTHROPIC_TOOL_CHOICE_TYPE_TO_OPENAI.get(c_type)
    if mapped is not None:
        return mapped, None
    return TOOL_CHOICE_AUTO, f"tool_choice (unknown_form: type={c_type or 'missing'!r})"


# ---------------------------------------------------------------------------
# Chat Completions ``finish_reason`` → Anthropic ``stop_reason``
# ---------------------------------------------------------------------------
# 智谱《对话补全》API 文档 ``ChatCompletionChunk.finish_reason`` enum：
#   stop / length / tool_calls / sensitive / network_error
# 同 doc ``ChatCompletionResponse.choices[].finish_reason`` 多列出
#   model_context_window_exceeded
# 共 6 个字面量。本仓库映射规则：
#   * stop                            -> end_turn       （自然结束 / 触发 stop 词）
#   * length                          -> max_tokens     （达到 token 上限）
#   * tool_calls                      -> tool_use       （命中工具）
#   * sensitive                       -> refusal        （内容安全审核拦截）
#   * network_error                   -> network_error  （上游推理异常，原值透传）
#   * model_context_window_exceeded   -> max_tokens     （超出上下文窗口；语义最接近）
#   * content_filter / function_call  保留 OpenAI 兼容映射（非主路径，便于代理兼容）
FINISH_REASON_STOP = "stop"
FINISH_REASON_LENGTH = "length"
FINISH_REASON_TOOL_CALLS = "tool_calls"
FINISH_REASON_CONTENT_FILTER = "content_filter"
FINISH_REASON_FUNCTION_CALL = "function_call"
# ZAI 专属
FINISH_REASON_SENSITIVE = "sensitive"
FINISH_REASON_NETWORK_ERROR = "network_error"
FINISH_REASON_MODEL_CONTEXT_WINDOW_EXCEEDED = "model_context_window_exceeded"

ANTHROPIC_STOP_REASON_END_TURN = "end_turn"
ANTHROPIC_STOP_REASON_MAX_TOKENS = "max_tokens"
ANTHROPIC_STOP_REASON_TOOL_USE = "tool_use"
ANTHROPIC_STOP_REASON_REFUSAL = "refusal"
ANTHROPIC_STOP_REASON_NETWORK_ERROR = "network_error"

_FINISH_REASON_TO_STOP_REASON: dict[str, str] = {
    FINISH_REASON_STOP: ANTHROPIC_STOP_REASON_END_TURN,
    FINISH_REASON_LENGTH: ANTHROPIC_STOP_REASON_MAX_TOKENS,
    FINISH_REASON_TOOL_CALLS: ANTHROPIC_STOP_REASON_TOOL_USE,
    FINISH_REASON_CONTENT_FILTER: ANTHROPIC_STOP_REASON_REFUSAL,
    FINISH_REASON_FUNCTION_CALL: ANTHROPIC_STOP_REASON_TOOL_USE,
    FINISH_REASON_SENSITIVE: ANTHROPIC_STOP_REASON_REFUSAL,
    FINISH_REASON_NETWORK_ERROR: ANTHROPIC_STOP_REASON_NETWORK_ERROR,
    FINISH_REASON_MODEL_CONTEXT_WINDOW_EXCEEDED: ANTHROPIC_STOP_REASON_MAX_TOKENS,
}


def map_finish_reason(finish_reason: str | None) -> str | None:
    """``finish_reason`` 字面量 → Anthropic ``stop_reason``。

    未知值原样返回，调用方决定如何展示（保留诊断价值）。``None`` 直透。
    """
    if finish_reason is None:
        return None
    return _FINISH_REASON_TO_STOP_REASON.get(str(finish_reason), str(finish_reason))


# ---------------------------------------------------------------------------
# Usage 字段名（Chat Completions wire format，与智谱《对话补全》API 文档
# ``ChatCompletionResponse.usage`` / ``ChatCompletionChunk.usage`` 一致）
# ---------------------------------------------------------------------------
USAGE_KEY_PROMPT_TOKENS = "prompt_tokens"
USAGE_KEY_COMPLETION_TOKENS = "completion_tokens"
USAGE_KEY_TOTAL_TOKENS = "total_tokens"
USAGE_KEY_PROMPT_TOKENS_DETAILS = "prompt_tokens_details"
USAGE_KEY_COMPLETION_TOKENS_DETAILS = "completion_tokens_details"
USAGE_KEY_CACHED_TOKENS = "cached_tokens"
USAGE_KEY_REASONING_TOKENS = "reasoning_tokens"

# ``REASONING_TOKEN_ALIASES`` 已迁出到 ``usage_aliases.py``，本处仅作 re-export
# 保持外部 import 路径稳定（``from .field_mapping import REASONING_TOKEN_ALIASES``）。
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
