"""0.4.5 §2.十八 离线对比：80K 窗口单轮 48 段读大文件，模拟修改前后的摘要长度、换入落点与整理次数。

不调用模型。摘要器为 mock：
- 修改前：每次整段重写，输出从首次 1,446 token 起每次多 250（0.4.4 V7 复测斜率）；
- 修改后：按 ``choose_plan`` 选写法，增量输出 = 增量预算并拼在旧摘要后，合并输出 = 合并目标。
摘要耗时 = 固定延迟 + 输出 / 速率，期间每过一段读入时长就多读进一段（在途增长，换入时只能原样保留）。
换入落点 = 固定开销 + 摘要 + 附件与补发 head + 最后一次迭代 + 在途读入。参数取 10-30 联调量级，只用于相对对比。
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from app.agent.context.compact_summary_budget import SummaryMode, choose_plan, summary_budget_tokens
from app.agent.context.config import AUTOCOMPACT_TRIGGER_RATIO, BACKGROUND_COMPACT_SOFT_RATIO

WINDOW = 80_000
FIXED_TOKENS = 38_500
PIECES = 48
PIECE_TOKENS = 4_000
#: 换入时的附件与补发 head（技能、checkpoint、context reset head）。
OVERHEAD_TOKENS = 1_500
FIRST_SUMMARY_TOKENS = 1_446
GROWTH_PER_REWRITE = 250
#: 增量拼接的分隔与固定标题约合的 token。
UPDATE_HEADER_TOKENS = 30
LATENCY_SECONDS = 6.0
OUTPUT_TOKENS_PER_SECOND = 250.0
SECONDS_PER_PIECE = 10.0


@dataclass
class Run:
    outputs: list[int] = field(default_factory=list)
    summaries: list[int] = field(default_factory=list)
    landings: list[int] = field(default_factory=list)
    modes: list[str] = field(default_factory=list)
    hard_line_hits: int = 0

    @property
    def compactions(self) -> int:
        return len(self.landings)


def _before(index: int, _summary: int) -> tuple[int, int, str]:
    output = FIRST_SUMMARY_TOKENS + GROWTH_PER_REWRITE * index
    return output, output, str(SummaryMode.FULL)


def _after(_index: int, summary: int) -> tuple[int, int, str]:
    plan = choose_plan(WINDOW, "prior" if summary else "", summary, consolidate=False)
    if plan.mode is SummaryMode.INCREMENTAL:
        return plan.target_tokens, summary + UPDATE_HEADER_TOKENS + plan.target_tokens, str(plan.mode)
    return plan.target_tokens, plan.target_tokens, str(plan.mode)


def simulate(summarizer) -> Run:
    """逐段读入：用量过软线且空闲就启动整理；整理完成后在下一段读入前换入。"""
    soft, hard = int(WINDOW * BACKGROUND_COMPACT_SOFT_RATIO), int(WINDOW * AUTOCOMPACT_TRIGGER_RATIO)
    run, summary, usage = Run(), 0, FIXED_TOKENS
    pending: tuple[int, int, str, int] | None = None  # (输出, 新摘要, 写法, 剩余段数)
    grown = 0
    for _ in range(PIECES):
        usage += PIECE_TOKENS
        if pending is not None:
            grown += 1
            output, new_summary, mode, remaining = pending
            pending = (output, new_summary, mode, remaining - 1)
            if remaining - 1 <= 0 or usage >= hard:
                run.hard_line_hits += usage >= hard and remaining - 1 > 0
                summary = new_summary
                usage = FIXED_TOKENS + summary + OVERHEAD_TOKENS + PIECE_TOKENS * (1 + grown)
                run.outputs.append(output)
                run.summaries.append(summary)
                run.landings.append(usage)
                run.modes.append(mode)
                pending, grown = None, 0
            continue
        if usage >= soft:
            output, new_summary, mode = summarizer(run.compactions, summary)
            seconds = LATENCY_SECONDS + output / OUTPUT_TOKENS_PER_SECOND
            pending = (output, new_summary, mode, math.ceil(seconds / SECONDS_PER_PIECE))
            grown = 0
    return run


def test_old_rewrite_grows_without_bound_and_new_scheme_stays_within_budget() -> None:
    before, after = simulate(_before), simulate(_after)
    assert before.compactions >= 2 and after.compactions >= 2
    # 修改前：摘要与落点随次数单调上涨。
    assert before.summaries == sorted(before.summaries) and before.summaries[-1] > before.summaries[0]
    assert before.landings[-1] > before.landings[0]
    # 修改后：摘要不超预算，落点有界且整体低于修改前。
    budget = summary_budget_tokens(WINDOW)
    assert max(after.summaries) <= budget
    assert max(after.landings) < max(before.landings)
    assert sum(after.outputs) / len(after.outputs) <= sum(before.outputs) / len(before.outputs) / 2
    assert after.hard_line_hits <= before.hard_line_hits


def test_merges_are_rare_relative_to_incremental_updates() -> None:
    after = simulate(_after)
    modes = after.modes[1:]  # 第一次没有旧摘要
    assert modes.count(str(SummaryMode.MERGE)) * 2 <= len(modes)
    assert str(SummaryMode.INCREMENTAL) in modes
