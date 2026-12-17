"""general-responses 内部字段映射表与小型纯函数。

只放稳定的映射表 + 不依赖业务上下文的小函数。任何含有 if / 条件分支的“流程性”
逻辑请放在 converter 文件，而不是这里。
"""

from __future__ import annotations

from typing import Any

from .constants import (
    ANTHROPIC_STOP_REASON_END_TURN,
    ANTHROPIC_STOP_REASON_MAX_TOKENS,
    ANTHROPIC_STOP_REASON_REFUSAL,
    ANTHROPIC_STOP_REASON_TOOL_USE,
    INCOMPLETE_REASON_CONTENT_FILTER,
    INCOMPLETE_REASON_MAX_OUTPUT_TOKENS,
    REASONING_EFFORT_HIGH,
    REASONING_EFFORT_LOW,
    REASONING_EFFORT_MEDIUM,
    REASONING_KEY_EFFORT,
    REASONING_KEY_SUMMARY,
    REASONING_SUMMARY_AUTO,
    RESPONSE_STATUS_COMPLETED,
    RESPONSE_STATUS_INCOMPLETE,
    TOOL_CHOICE_AUTO,
    TOOL_CHOICE_NONE,
    TOOL_CHOICE_REQUIRED,
    TOOL_TYPE_FUNCTION,
)

# ---------------------------------------------------------------------------
# Anthropic ``thinking.budget_tokens`` → Responses ``reasoning.effort``
# ---------------------------------------------------------------------------
# 阈值参考生产 ``app/application/converters/anthropic_to_openai_request.py::_BUDGET_TO_EFFORT``，
# 与 OpenAI 文档建议保持一致：
#   * ≤ 1024  → low
#   * ≤ 2048  → medium
#   * 否则     → high
_REASONING_EFFORT_BUCKETS: tuple[tuple[int, str], ...] = (
    (1024, REASONING_EFFORT_LOW),
    (2048, REASONING_EFFORT_MEDIUM),
)


def budget_tokens_to_effort(budget_tokens: int) -> str:
    """根据 thinking budget 阈值返回 Responses ``reasoning.effort``。

    ``budget_tokens`` 为 0 或负数视为最低 effort（避免上游报错）。
    """
    for ceiling, effort in _REASONING_EFFORT_BUCKETS:
        if budget_tokens <= ceiling:
            return effort
    return REASONING_EFFORT_HIGH


def build_default_reasoning_payload(effort: str) -> dict[str, str]:
    """返回 Responses ``reasoning`` 字段标准载荷（含 summary=auto）。

    ``summary=auto`` 由模型自行决定是否产出 reasoning 摘要文本；命中率低于
    ``detailed``，但避免每轮稳定产出摘要后被 DAB 回传为裸 reasoning item
    （无 ``encrypted_content``）导致 Responses 多轮在第 2 轮起失败。
    缺失该字段时 reasoning 摘要将为空，仅在
    ``usage.output_tokens_details.reasoning_tokens`` 中体现。
    """
    return {
        REASONING_KEY_EFFORT: effort,
        REASONING_KEY_SUMMARY: REASONING_SUMMARY_AUTO,
    }


# ---------------------------------------------------------------------------
# Anthropic ``tool_choice`` → Responses ``tool_choice``
# ---------------------------------------------------------------------------
_ANTHROPIC_TOOL_CHOICE_TYPE_TO_RESPONSES: dict[str, str] = {
    "any": TOOL_CHOICE_REQUIRED,
    "auto": TOOL_CHOICE_AUTO,
    "none": TOOL_CHOICE_NONE,
    "required": TOOL_CHOICE_REQUIRED,
}


def map_tool_choice(
    value: str | dict[str, Any] | None,
) -> tuple[str | dict[str, Any] | None, str | None]:
    """将 Anthropic ``tool_choice`` 映射为 Responses 形式。

    返回 ``(mapped_value, audit_tag)``：

      * ``None`` -> ``(None, None)``
      * 字符串 -> ``(原值, None)``（视为用户显式意图，调用方/上游自行校验）
      * ``{"type":"tool", "name":"..."}`` -> ``({"type":"function", "name":"..."}, None)``
      * ``{"type":"any"|"required"|"auto"|"none"}`` -> ``(对应字符串, None)``
      * **非 dict 非 str** 或 **未知 dict.type** -> ``("auto", "tool_choice (unknown_form: ...)")``

    未知形态仍保守降级为 ``"auto"`` 保证上游能成功收到请求，但同时返回审计标签
    让 builder 写入 ``_ignored_fields``，避免无声吞掉客户端的非法 / 未识别输入。
    与 ``general_completions/field_mapping.map_tool_choice`` 同形。
    """
    if value is None:
        return None, None
    if isinstance(value, str):
        return value, None
    if not isinstance(value, dict):
        return TOOL_CHOICE_AUTO, f"tool_choice (unknown_form: {type(value).__name__})"

    c_type = str(value.get("type") or "")
    if c_type == "tool":
        return {"type": TOOL_TYPE_FUNCTION, "name": str(value.get("name") or "")}, None
    mapped = _ANTHROPIC_TOOL_CHOICE_TYPE_TO_RESPONSES.get(c_type)
    if mapped is not None:
        return mapped, None
    return TOOL_CHOICE_AUTO, f"tool_choice (unknown_form: type={c_type or 'missing'!r})"


# ---------------------------------------------------------------------------
# Responses ``status`` / ``incomplete_details`` → Anthropic ``stop_reason``
# ---------------------------------------------------------------------------
# 优先级：
#   1. function_call 出现 -> tool_use
#   2. status=incomplete + reason=max_output_tokens -> max_tokens
#   3. status=incomplete + reason=content_filter -> refusal
#   4. status=completed -> end_turn
#   5. 其他 -> 原样字符串（透传）
_INCOMPLETE_REASON_TO_STOP_REASON: dict[str, str] = {
    INCOMPLETE_REASON_MAX_OUTPUT_TOKENS: ANTHROPIC_STOP_REASON_MAX_TOKENS,
    INCOMPLETE_REASON_CONTENT_FILTER: ANTHROPIC_STOP_REASON_REFUSAL,
}


def map_stop_reason(
    *,
    status: str | None,
    incomplete_reason: str | None,
    has_function_call: bool,
) -> str | None:
    """根据 Responses 终止信号推导 Anthropic 风格 ``stop_reason``。

    返回 ``None`` 表示无法推导，调用方应保留原始 status 字符串。
    """
    if has_function_call:
        return ANTHROPIC_STOP_REASON_TOOL_USE
    if status == RESPONSE_STATUS_INCOMPLETE and incomplete_reason:
        mapped = _INCOMPLETE_REASON_TO_STOP_REASON.get(incomplete_reason)
        if mapped is not None:
            return mapped
    if status == RESPONSE_STATUS_COMPLETED:
        return ANTHROPIC_STOP_REASON_END_TURN
    return None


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
