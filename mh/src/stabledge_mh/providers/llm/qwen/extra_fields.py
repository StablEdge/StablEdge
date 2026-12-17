"""Qwen 专属请求字段透传与审计。

从 ``llm_request_builder.py`` 拆出，承载 Qwen 专属字段过滤、校验与审计：
  * ``enable_thinking`` / ``thinking_budget``：将 Anthropic ``thinking`` 字段
    （``{"type":"enabled|disabled","budget_tokens":...}``）映射为 Qwen 顶层
    ``enable_thinking: bool`` + ``thinking_budget: int``（``docs/OpenAI兼容-
    Chat.md`` "enable_thinking" / "thinking_budget" 行）。
  * tool_choice 思考模式互斥：百炼《OpenAI 兼容 - Chat》文档 "tool_choice" 行
    "思考模式的模型不支持强制调用某个工具"。当 ``enable_thinking=true`` 且
    上游收到 ``required`` / ``{type:function,...}`` 强制调用时，会 400。本
    模块把强制调用降级为 ``auto`` + 审计标签，让请求成功。

builder 保持瘦身（编排），所有 Qwen 专属字段逻辑集中在本文件。

> 其它 Qwen 字段（``enable_search`` / ``search_options`` / ``modalities`` /
> ``audio`` / ``skill`` / ``vl_high_resolution_images`` / ``parallel_tool_calls``
> 等）首版**不实现**；统一从 ``LlmRequest`` 显式透传位接入是后续 PR
> 的 scope。
"""

from __future__ import annotations

from typing import Any

from .constants import (
    QWEN_EFFORT_TO_THINKING_BUDGET,
    REQ_KEY_TOOL_CHOICE,
    TOOL_CHOICE_AUTO,
    TOOL_KEY_FUNCTION,
    TOOL_KEY_TYPE,
)
from .field_mapping import normalize_thinking_budget

_THINKING_TYPE_DISABLED = "disabled"
_THINKING_TYPE_ENABLED = "enabled"
_THINKING_TYPE_ADAPTIVE = "adaptive"

# 思考模式下强制工具调用的字面量集合（百炼《OpenAI 兼容 - Chat》文档 "tool_choice"）。
_FORCED_TOOL_CHOICE_STRINGS: frozenset[str] = frozenset({"required"})


def normalize_thinking(
    value: Any,
    *,
    effort_hint: str | None = None,
) -> tuple[bool | None, int | None, list[str]]:
    """``LlmRequest.thinking`` → Qwen ``(enable_thinking, thinking_budget, audit)``。

    Unified 形态：``{"type":"enabled"|"adaptive"|"disabled", "budget_tokens":N}``；
    Qwen 形态：顶层 ``enable_thinking: bool`` + 可选 ``thinking_budget: int``。

    ``effort_hint`` 是 builder 经 :func:`apply_thinking_effort` 解析后
    传入的 effort 字符串（来自 ``thinking_efforts[].wire``），仅在
    ``enabled`` / ``adaptive`` 分支使用。``budget_tokens`` 优先级最高
    （caller 直接给了字面 budget），其次才查
    :data:`QWEN_EFFORT_TO_THINKING_BUDGET`。

    返回 ``(enable_thinking, thinking_budget, audit_tags)``：
      * ``enable_thinking``：``True`` / ``False`` / ``None``（不上送）
      * ``thinking_budget``：正整数 / ``None``（不上送，让上游用默认值）
      * ``audit_tags``：非法 / 被剥离字段审计

    规则：
      * ``thinking is None`` -> 不上送（让 Qwen 用模型默认 enable_thinking）
      * ``type=="disabled"`` -> ``enable_thinking=False``
      * ``type=="enabled"`` / ``"adaptive"`` -> ``enable_thinking=True``，
        budget 优先 ``budget_tokens`` > effort 表 > ``None``
      * 非 dict / 未知 type -> ``enable_thinking=None`` + 审计
    """
    audit: list[str] = []
    if value is None:
        return None, None, audit
    if not isinstance(value, dict):
        audit.append(f"thinking (unknown_form: {type(value).__name__})")
        return None, None, audit

    raw_type = value.get("type")
    type_str = raw_type.lower() if isinstance(raw_type, str) and raw_type else None
    if type_str == _THINKING_TYPE_DISABLED:
        # 禁用思考时，``thinking_budget`` 无意义，不上送。
        if "budget_tokens" in value:
            audit.append(
                "thinking.budget_tokens (stripped: thinking disabled, budget_tokens has no effect)"
            )
        return False, None, audit
    if type_str in {_THINKING_TYPE_ENABLED, _THINKING_TYPE_ADAPTIVE}:
        budget = normalize_thinking_budget(value.get("budget_tokens"))
        if "budget_tokens" in value and budget is None:
            raw_budget = value.get("budget_tokens")
            audit.append(
                "thinking.budget_tokens "
                f"(stripped: invalid value={raw_budget!r}, must be positive int)"
            )
        if budget is None and effort_hint:
            budget = QWEN_EFFORT_TO_THINKING_BUDGET.get(str(effort_hint).strip().lower())
        return True, budget, audit

    audit.append(f"thinking (invalid_type: {raw_type!r})")
    return None, None, audit


def resolve_tool_choice_for_thinking(
    body: dict[str, Any],
    *,
    enable_thinking: bool | None,
    on_by_default: bool = False,
) -> list[str]:
    """思考模式 + 强制工具调用互斥：降级为 ``auto`` 并写入审计。

    百炼《OpenAI 兼容 - Chat》文档 "tool_choice" 行明确 "思考模式的模型不支持
    强制调用某个工具"。命中时（``enable_thinking=True`` + ``tool_choice``
    为 ``required`` 字面量或 ``{type:function,...}``）：
      * 把 ``body[REQ_KEY_TOOL_CHOICE]`` 改为 ``"auto"``
      * 返回审计标签 ``thinking->tool_choice (downgraded: auto)``

    ``enable_thinking != True`` 或 ``tool_choice`` 已是兼容形态时不动 body。

    ``enable_thinking is None``（请求没说、不上送）时上游按模型默认走：
    ``on_by_default=True``（模型声明 ``thinking_forced`` / ``default_thinking``）
    同样视为思考模式，否则默认开思考的模型会因强制调用 400。
    """
    audit: list[str] = []
    thinking_on = enable_thinking if enable_thinking is not None else on_by_default
    if thinking_on is not True:
        return audit
    why = "thinking on by model default" if enable_thinking is None else "qwen thinking mode"
    current = body.get(REQ_KEY_TOOL_CHOICE)
    if current is None:
        return audit
    if isinstance(current, str):
        if current.strip().lower() in _FORCED_TOOL_CHOICE_STRINGS:
            body[REQ_KEY_TOOL_CHOICE] = TOOL_CHOICE_AUTO
            audit.append(
                "tool_choice "
                f"(downgraded from {current!r} to auto: {why}; "
                "qwen does not support forced tool selection while thinking)"
            )
        return audit
    if isinstance(current, dict):
        if str(current.get(TOOL_KEY_TYPE) or "").lower() == TOOL_KEY_FUNCTION:
            body[REQ_KEY_TOOL_CHOICE] = TOOL_CHOICE_AUTO
            audit.append(
                "tool_choice "
                f"(downgraded from forced function to auto: {why}; "
                "qwen does not support forced tool selection while thinking)"
            )
    return audit
