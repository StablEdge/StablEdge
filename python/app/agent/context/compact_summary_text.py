"""摘要正文：识别切点前历史开头的旧摘要、选定写法、把模型回复拼成最终摘要（0.4.5 §2.十八）。

旧摘要的判定只认常量前缀：历史第一条真正的消息（跳过 system 与远端场景说明，与 ``context_cycle.message_anchor``
同一口径）是 ``HumanMessage``，正文以 ``SUMMARY_HANDOFF_PREFIX`` 开头、去掉它后再以 ``HANDOFF_SUMMARY_PREFIX`` 开头。
两段前缀都只由压缩写出（前端按同一常量重建），增量拼接后的摘要仍以它们开头，再次进入时同样识别。

拼接容错（任何情况下都不丢旧摘要、不拼残缺结构）：

- 增量：有非空 ``<handoff_update>`` → 旧摘要原文 + 分隔 + 固定标题 + 更新段；模型改写了完整 ``<handoff_state>``、
  或没有标签但有正文 → 按全量摘要替换；更新段为空 → 抛 ``EmptySummaryError``。
- 合并 / 全量：有非空 ``<handoff_state>``（或旧版 ``<summary>``）或无标签正文 → 替换；合并时模型只写了更新段 →
  仍按增量追加在旧摘要后；都为空 → 抛 ``EmptySummaryError``。

``EmptySummaryError`` 让这次整理按失败处理：后台整理丢弃结果（计入失败熔断）、真实历史原样保留；硬线切点整理退回
整段同步压缩；同步压缩走保守降级。只保留旧摘要换入会把它到切点之间新增的几轮一并切掉，所以不这样做。
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Any

from app.agent.context.compact_constants import SUMMARY_HANDOFF_PREFIX
from app.agent.context.compact_summary_budget import (
    COMPACT_SUMMARY_UPDATE_HEADER,
    COMPACT_SUMMARY_UPDATE_SEPARATOR,
    HANDOFF_STATE_TAG,
    HANDOFF_UPDATE_TAG,
    LEGACY_SUMMARY_TAG,
    SummaryMode,
    SummaryPlan,
    as_merge,
    choose_plan,
    merge_target_tokens,
)
from app.agent.context.config import TOKEN_ESTIMATE_DEFAULT_RATIO
from app.agent.context.prompt import HANDOFF_SUMMARY_PREFIX
from app.agent.context.tokens import scaled_estimate_tokens
from app.agent.prompts.definition import escape_definition_tags
from app.primitives.messages import BaseMessage, HumanMessage, SystemMessage

_ALL_TAGS = (HANDOFF_STATE_TAG, HANDOFF_UPDATE_TAG, LEGACY_SUMMARY_TAG)
# 正文里残留的本组标签（未闭合、嵌套、重复）一律去掉，拼出的摘要里不出现裸标签。
_STRAY_TAG_RE = re.compile(r"<\s*/?\s*(?:" + "|".join(_ALL_TAGS) + r")\s*>", re.IGNORECASE)


class EmptySummaryError(RuntimeError):
    """摘要回复里没有可用正文。文案避开瞬时错误标记，后台整理按非瞬时失败计。"""


def _first_history_message(messages: Sequence[BaseMessage]) -> BaseMessage | None:
    from app.agent.prompts.remote_surface import REMOTE_SURFACE_CONTEXT

    for message in messages:
        if isinstance(message, SystemMessage):
            continue
        if isinstance(message, HumanMessage) and message.content == REMOTE_SURFACE_CONTEXT:
            continue
        return message
    return None


def prior_summary_text(messages: Sequence[BaseMessage]) -> str:
    """历史开头那份压缩摘要的正文（去掉 handoff 前缀，以 ``Handoff State:`` 开头）；没有时为空串。"""
    first = _first_history_message(messages)
    if not isinstance(first, HumanMessage) or not isinstance(first.content, str):
        return ""
    if not first.content.startswith(SUMMARY_HANDOFF_PREFIX):
        return ""
    body = first.content[len(SUMMARY_HANDOFF_PREFIX) :]
    return body if body.startswith(HANDOFF_SUMMARY_PREFIX) else ""


def summary_tokens(text: str, ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO) -> int:
    """摘要正文的 token 估算（与换入后摘要消息同一口径，按会话校准比例换算）。"""
    return scaled_estimate_tokens([HumanMessage(content=text)], ratio) if text else 0


def plan_for_history(
    messages: Sequence[BaseMessage],
    context_window: int,
    ratio: float = TOKEN_ESTIMATE_DEFAULT_RATIO,
    *,
    consolidate: bool,
) -> SummaryPlan:
    """按要摘要的历史选写法：开头有旧摘要时增量或合并，否则全量。"""
    prior = prior_summary_text(messages)
    return choose_plan(context_window, prior, summary_tokens(prior, ratio), consolidate=consolidate)


def prior_summary_message(plan: SummaryPlan) -> HumanMessage:
    """旧摘要的消息形态（与换入后的第一条消息逐字一致）。"""
    return HumanMessage(content=SUMMARY_HANDOFF_PREFIX + plan.prior_text)


def prior_visible(plan: SummaryPlan, messages: Sequence[BaseMessage]) -> bool:
    """实际发出的历史里仍以这份旧摘要开头；不用旧摘要的计划恒为真。"""
    return not plan.uses_prior or prior_summary_text(messages) == plan.prior_text


def main_prefix_plan(plan: SummaryPlan, wire_history: Sequence[BaseMessage], context_window: int) -> SummaryPlan:
    """主前缀请求不能改前缀：旧摘要不在 wire 开头时改写全量（提示词不提旧摘要），目标取合并目标，结果整份替换。"""
    if prior_visible(plan, wire_history):
        return plan
    return SummaryPlan(
        SummaryMode.FULL, merge_target_tokens(context_window), plan.budget_tokens, plan.prior_text, plan.prior_tokens
    )


def with_prior_restored(
    plan: SummaryPlan, messages: list[BaseMessage], context_window: int
) -> tuple[SummaryPlan, list[BaseMessage]]:
    """独立请求按预算裁掉了开头的旧摘要：降级为合并，并把旧摘要放回请求开头，模型才合得进它。

    增量要求模型看见旧摘要、只写之后的变化；看不见时写出的「更新段」会遗漏被裁掉的那几轮。合并则输出完整摘要。
    """
    if prior_visible(plan, messages):
        return plan, messages
    return as_merge(plan, context_window), [prior_summary_message(plan), *messages]


def _tagged(raw: str, tag: str) -> str | None:
    """标签内的正文：成对时取第一段；只有开标签（输出被截断）时取其后全部；没有标签返回 ``None``。"""
    match = re.search(rf"<{tag}>(.*?)</{tag}>", raw, re.DOTALL)
    if match:
        return match.group(1)
    opener = raw.find(f"<{tag}>")
    return raw[opener + len(tag) + 2 :] if opener >= 0 else None


def _clean(text: str | None) -> str:
    return _STRAY_TAG_RE.sub("", text or "").strip()


def _replacement(body: str) -> str:
    return HANDOFF_SUMMARY_PREFIX + escape_definition_tags(body)


def _appended(plan: SummaryPlan, update: str) -> str:
    return (
        plan.prior_text
        + COMPACT_SUMMARY_UPDATE_SEPARATOR
        + COMPACT_SUMMARY_UPDATE_HEADER
        + escape_definition_tags(update)
    )


def compose_summary_text(raw: str, plan: SummaryPlan) -> tuple[str, SummaryMode]:
    """模型回复 → 最终摘要正文（已转义）与实际落地的写法；没有可用正文时抛 ``EmptySummaryError``。"""
    update_raw = _tagged(raw, HANDOFF_UPDATE_TAG)
    state_raw = _tagged(raw, HANDOFF_STATE_TAG)
    if state_raw is None:
        state_raw = _tagged(raw, LEGACY_SUMMARY_TAG)
    update, state = _clean(update_raw), _clean(state_raw)
    if plan.mode is SummaryMode.INCREMENTAL and update:
        return _appended(plan, update), SummaryMode.INCREMENTAL
    if state:
        return _replacement(state), SummaryMode.FULL if not plan.prior_text else SummaryMode.MERGE
    if update and plan.uses_prior:
        return _appended(plan, update), SummaryMode.INCREMENTAL
    body = update or ("" if update_raw is not None or state_raw is not None else _clean(raw))
    if not body:
        raise EmptySummaryError("compaction reply carried no summary text")
    return _replacement(body), SummaryMode.FULL if not plan.prior_text else SummaryMode.MERGE


def summary_diagnostics(plan: SummaryPlan, applied: SummaryMode, text: str, ratio: float) -> dict[str, Any]:
    """压缩审计 diagnostics：计划与实际写法、预算、旧摘要与新摘要的估算、更新段数、是否超预算。"""
    total = summary_tokens(text, ratio)
    return {
        "summary_mode": str(plan.mode),
        "summary_applied_mode": str(applied),
        "summary_target_tokens": plan.target_tokens,
        "summary_budget_tokens": plan.budget_tokens,
        "summary_prior_tokens": plan.prior_tokens,
        "summary_tokens_est": total,
        "summary_update_count": text.count(COMPACT_SUMMARY_UPDATE_HEADER),
        "summary_over_budget": total > plan.budget_tokens,
    }
