"""压缩摘要的输出预算与写法（0.4.5 §2.十八）：按窗口比例定预算，后台整理在旧摘要后增量追加、超预算再合并。

旧做法每次把「旧摘要 + 新内容」整段重写，输出随轮次单调变长（80K 窗口实测 1.4k→4.9k token），生成越来越慢，
在途读入越来越多，换入落点一路爬升。这里只放常量与预算算术；判定旧摘要、拼接与诊断见 ``compact_summary_text``。

预算只写进提示词，不设 ``max_tokens``：整条链路不下发输出上限（由 model-hub 按模型决定），硬截断还会让交接文本残缺。
模型超写不截断，下一次按旧摘要长度自然转为合并。
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

# 摘要总预算 = 窗口 × 比例，夹在上下限之间。下限对齐 80K 实测首次摘要（1,446 token）；上限沿用原提示词的
# 「about 4000 tokens」，200K 及以上窗口行为不变。
COMPACT_SUMMARY_BUDGET_WINDOW_RATIO = 0.03
COMPACT_SUMMARY_BUDGET_MIN_TOKENS = 1_500
COMPACT_SUMMARY_BUDGET_MAX_TOKENS = 4_000
# 合并重写的目标 = 总预算 × 该比例：合并后留出几次增量的余量，不必次次合并。
COMPACT_SUMMARY_MERGE_TARGET_RATIO = 0.6
# 单次增量的目标 = 总预算 × 该比例，且不低于下限（要装下当前状态、剩余步骤与最新意图三段）。
COMPACT_SUMMARY_DELTA_RATIO = 0.2
COMPACT_SUMMARY_DELTA_MIN_TOKENS = 400

# 摘要正文的标签名：全量 / 合并写 handoff_state，增量写 handoff_update；旧版产物用 summary。
HANDOFF_STATE_TAG = "handoff_state"
HANDOFF_UPDATE_TAG = "handoff_update"
LEGACY_SUMMARY_TAG = "summary"
# 增量拼接：旧摘要原文 + 分隔 + 固定标题 + 更新段。标题与分隔都是常量，再次作为旧摘要时按它计数。
COMPACT_SUMMARY_UPDATE_SEPARATOR = "\n\n"
COMPACT_SUMMARY_UPDATE_HEADER = (
    "Handoff Update (supersedes the earlier Current Task State, Remaining Steps and Exact Latest User Intent):\n"
)


class SummaryMode(StrEnum):
    """摘要写法；取值进压缩审计 diagnostics 的 ``summary_mode``。"""

    #: 没有旧摘要：写完整 handoff_state。
    FULL = "full"
    #: 旧摘要原样保留，只写它之后的更新段。
    INCREMENTAL = "incremental"
    #: 旧摘要与之后的内容合并成一份完整 handoff_state（手动压缩、整段同步压缩、超预算时）。
    MERGE = "merge"


@dataclass(frozen=True)
class SummaryPlan:
    """一次摘要请求的写法与目标长度。``prior_text`` 是切点前历史开头那份旧摘要的正文（不含 handoff 前缀）。"""

    mode: SummaryMode
    #: 本次输出的目标 token（写进提示词）。
    target_tokens: int
    #: 本窗口的摘要总预算；增量后旧摘要会超过它时转为合并。
    budget_tokens: int
    prior_text: str = ""
    prior_tokens: int = 0

    @property
    def uses_prior(self) -> bool:
        return bool(self.prior_text) and self.mode is not SummaryMode.FULL


def summary_budget_tokens(context_window: int) -> int:
    raw = int(max(0, context_window) * COMPACT_SUMMARY_BUDGET_WINDOW_RATIO)
    return max(COMPACT_SUMMARY_BUDGET_MIN_TOKENS, min(COMPACT_SUMMARY_BUDGET_MAX_TOKENS, raw))


def merge_target_tokens(context_window: int) -> int:
    return int(summary_budget_tokens(context_window) * COMPACT_SUMMARY_MERGE_TARGET_RATIO)


def delta_budget_tokens(context_window: int) -> int:
    delta = int(summary_budget_tokens(context_window) * COMPACT_SUMMARY_DELTA_RATIO)
    return max(COMPACT_SUMMARY_DELTA_MIN_TOKENS, delta)


def full_plan(context_window: int) -> SummaryPlan:
    budget = summary_budget_tokens(context_window)
    return SummaryPlan(mode=SummaryMode.FULL, target_tokens=budget, budget_tokens=budget)


def choose_plan(context_window: int, prior_text: str, prior_tokens: int, *, consolidate: bool) -> SummaryPlan:
    """有旧摘要时：要求合并、或旧摘要加一次增量会超过总预算 → 合并；否则增量。没有旧摘要 → 全量。"""
    if not prior_text:
        return full_plan(context_window)
    budget = summary_budget_tokens(context_window)
    delta = delta_budget_tokens(context_window)
    if consolidate or prior_tokens + delta > budget:
        return SummaryPlan(SummaryMode.MERGE, merge_target_tokens(context_window), budget, prior_text, prior_tokens)
    return SummaryPlan(SummaryMode.INCREMENTAL, delta, budget, prior_text, prior_tokens)


def as_merge(plan: SummaryPlan, context_window: int) -> SummaryPlan:
    """降级为合并（旧摘要不在实际发出的请求里时用）；全量计划原样返回。"""
    if plan.mode is not SummaryMode.INCREMENTAL:
        return plan
    return SummaryPlan(
        SummaryMode.MERGE, merge_target_tokens(context_window), plan.budget_tokens, plan.prior_text, plan.prior_tokens
    )
