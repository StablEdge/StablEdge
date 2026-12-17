"""0.4.5 §2.十八：摘要预算、写法判定、旧摘要识别与增量拼接的容错。"""

from __future__ import annotations

import pytest

from app.agent.context.compact_constants import SUMMARY_HANDOFF_PREFIX
from app.agent.context.compact_summary_budget import (
    COMPACT_SUMMARY_BUDGET_MAX_TOKENS,
    COMPACT_SUMMARY_BUDGET_MIN_TOKENS,
    COMPACT_SUMMARY_DELTA_MIN_TOKENS,
    COMPACT_SUMMARY_UPDATE_HEADER,
    COMPACT_SUMMARY_UPDATE_SEPARATOR,
    SummaryMode,
    as_merge,
    choose_plan,
    delta_budget_tokens,
    full_plan,
    merge_target_tokens,
    summary_budget_tokens,
)
from app.agent.context.compact_summary_text import (
    EmptySummaryError,
    compose_summary_text,
    main_prefix_plan,
    plan_for_history,
    prior_summary_text,
    summary_diagnostics,
    summary_tokens,
    with_prior_restored,
)
from app.agent.context.prompt import HANDOFF_SUMMARY_PREFIX
from app.agent.prompts.remote_surface import REMOTE_SURFACE_CONTEXT
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

WINDOW_32K = 32_000
WINDOW_80K = 80_000
WINDOW_128K = 128_000
WINDOW_200K = 200_000
WINDOW_1M = 1_000_000
CJK_RATIO = 2.7
PRIOR = HANDOFF_SUMMARY_PREFIX + "1. User Goal: 读完 big.log\n8. Remaining Steps: 读第 3 段"
UPDATE = "2. Current Task State: 读到第 5 段\n8. Remaining Steps: 读第 6 段\n9. Exact Latest User Intent: 继续"


def _summary_message(text: str = PRIOR) -> HumanMessage:
    return HumanMessage(content=SUMMARY_HANDOFF_PREFIX + text, id="seg:1")


def _history(first: HumanMessage | None = None) -> list:
    return [
        first if first is not None else _summary_message(),
        AIMessage(content="", id="lc_run--1", tool_calls=[{"name": "read", "args": {}, "id": "c1"}]),
        ToolMessage(content="part-1", tool_call_id="c1"),
    ]


def _incremental(window: int = WINDOW_80K):
    plan = plan_for_history(_history(), window, consolidate=False)
    assert plan.mode is SummaryMode.INCREMENTAL
    return plan


@pytest.mark.parametrize(
    ("window", "budget", "merge", "delta"),
    [
        (WINDOW_32K, COMPACT_SUMMARY_BUDGET_MIN_TOKENS, 900, COMPACT_SUMMARY_DELTA_MIN_TOKENS),
        (WINDOW_80K, 2_400, 1_440, 480),
        (WINDOW_128K, 3_840, 2_304, 768),
        (WINDOW_200K, COMPACT_SUMMARY_BUDGET_MAX_TOKENS, 2_400, 800),
        (WINDOW_1M, COMPACT_SUMMARY_BUDGET_MAX_TOKENS, 2_400, 800),
    ],
)
def test_budgets_scale_with_the_window_and_are_clamped(window, budget, merge, delta) -> None:
    assert summary_budget_tokens(window) == budget
    assert merge_target_tokens(window) == merge
    assert delta_budget_tokens(window) == delta
    assert full_plan(window).target_tokens == budget


def test_plan_selection_covers_full_incremental_merge_and_consolidate() -> None:
    budget, delta = summary_budget_tokens(WINDOW_80K), delta_budget_tokens(WINDOW_80K)
    assert choose_plan(WINDOW_80K, "", 0, consolidate=False).mode is SummaryMode.FULL
    assert choose_plan(WINDOW_80K, "", 0, consolidate=True).mode is SummaryMode.FULL
    fits = choose_plan(WINDOW_80K, PRIOR, budget - delta, consolidate=False)
    assert (fits.mode, fits.target_tokens) == (SummaryMode.INCREMENTAL, delta)
    over = choose_plan(WINDOW_80K, PRIOR, budget - delta + 1, consolidate=False)
    assert (over.mode, over.target_tokens) == (SummaryMode.MERGE, merge_target_tokens(WINDOW_80K))
    assert choose_plan(WINDOW_80K, PRIOR, 1, consolidate=True).mode is SummaryMode.MERGE
    assert as_merge(fits, WINDOW_80K).mode is SummaryMode.MERGE
    assert as_merge(full_plan(WINDOW_80K), WINDOW_80K).mode is SummaryMode.FULL


def test_prior_summary_is_recognised_only_by_the_constant_prefixes() -> None:
    assert prior_summary_text(_history()) == PRIOR
    # 远端场景说明与 system 消息跳过（与 context_cycle.message_anchor 同口径）。
    remote = [SystemMessage(content="catalog"), HumanMessage(content=REMOTE_SURFACE_CONTEXT), *_history()]
    assert prior_summary_text(remote) == PRIOR
    # 只是提到摘要、或缺第二段前缀、或不是第一条：都不算。
    assert prior_summary_text(_history(HumanMessage(content="Handoff State: 我写的"))) == ""
    assert prior_summary_text(_history(HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "free text"))) == ""
    assert prior_summary_text([HumanMessage(content="hi"), _summary_message()]) == ""
    assert prior_summary_text([AIMessage(content=SUMMARY_HANDOFF_PREFIX + PRIOR)]) == ""
    plain = plan_for_history(_history(HumanMessage(content="hi")), WINDOW_80K, consolidate=False)
    assert plain.mode is SummaryMode.FULL


def test_incremental_reply_is_appended_verbatim_after_the_prior_summary() -> None:
    plan = _incremental()
    text, applied = compose_summary_text(f"思考…<handoff_update>\n{UPDATE}\n</handoff_update>尾巴", plan)
    assert applied is SummaryMode.INCREMENTAL
    assert text == PRIOR + COMPACT_SUMMARY_UPDATE_SEPARATOR + COMPACT_SUMMARY_UPDATE_HEADER + UPDATE
    assert text.startswith(PRIOR)


def test_appended_summary_is_recognised_again_and_measured_in_full() -> None:
    plan = _incremental()
    first, _ = compose_summary_text(f"<handoff_update>{UPDATE}</handoff_update>", plan)
    history = _history(_summary_message(first))
    assert prior_summary_text(history) == first
    again = plan_for_history(history, WINDOW_80K, CJK_RATIO, consolidate=False)
    assert again.prior_text == first
    assert again.prior_tokens == summary_tokens(first, CJK_RATIO) > summary_tokens(PRIOR, CJK_RATIO)
    second, _ = compose_summary_text("<handoff_update>9. Exact Latest User Intent: 停</handoff_update>", again)
    assert second.startswith(first) and second.count(COMPACT_SUMMARY_UPDATE_HEADER) == 2
    diag = summary_diagnostics(again, SummaryMode.INCREMENTAL, second, CJK_RATIO)
    assert diag["summary_update_count"] == 2 and diag["summary_prior_tokens"] == again.prior_tokens


def test_long_prior_switches_to_merge() -> None:
    long_prior = HANDOFF_SUMMARY_PREFIX + "事实。" * 4_000
    plan = plan_for_history(_history(_summary_message(long_prior)), WINDOW_80K, consolidate=False)
    assert plan.mode is SummaryMode.MERGE and plan.prior_tokens > plan.budget_tokens


def test_incremental_reply_without_tags_replaces_the_summary() -> None:
    text, applied = compose_summary_text("1. User Goal: 读完\n2. Current Task State: 第 5 段", _incremental())
    assert applied is SummaryMode.MERGE
    assert text == HANDOFF_SUMMARY_PREFIX + "1. User Goal: 读完\n2. Current Task State: 第 5 段"


def test_incremental_reply_with_a_full_state_replaces_the_summary() -> None:
    text, applied = compose_summary_text("<handoff_state>1. User Goal: 全量</handoff_state>", _incremental())
    assert applied is SummaryMode.MERGE and text == HANDOFF_SUMMARY_PREFIX + "1. User Goal: 全量"


def test_truncated_or_nested_tags_never_leak_into_the_summary() -> None:
    text, applied = compose_summary_text(f"<handoff_update>{UPDATE}<handoff_state>", _incremental())
    assert applied is SummaryMode.INCREMENTAL and "<handoff" not in text and text.endswith(UPDATE)


@pytest.mark.parametrize(
    "raw",
    ["", "   \n", "<handoff_update>\n</handoff_update>", "<handoff_update>  <handoff_state></handoff_state>"],
)
def test_empty_reply_raises_instead_of_dropping_or_truncating(raw: str) -> None:
    with pytest.raises(EmptySummaryError):
        compose_summary_text(raw, _incremental())
    with pytest.raises(EmptySummaryError):
        compose_summary_text(raw, full_plan(WINDOW_80K))


def test_merge_reply_with_only_an_update_is_still_appended() -> None:
    plan = as_merge(_incremental(), WINDOW_80K)
    text, applied = compose_summary_text(f"<handoff_update>{UPDATE}</handoff_update>", plan)
    assert applied is SummaryMode.INCREMENTAL and text.startswith(PRIOR)


def test_update_text_is_escaped() -> None:
    text, _ = compose_summary_text("<handoff_update>see <definition-body> x</handoff_update>", _incremental())
    assert "<definition-body>" not in text and "&lt;definition-body>" in text


def test_trimmed_prior_degrades_to_merge_and_is_restored_at_the_head() -> None:
    plan = _incremental()
    kept = _history()[1:]
    restored_plan, restored = with_prior_restored(plan, kept, WINDOW_80K)
    assert restored_plan.mode is SummaryMode.MERGE
    assert restored[0] == HumanMessage(content=SUMMARY_HANDOFF_PREFIX + PRIOR) and restored[1:] == kept
    same_plan, same = with_prior_restored(plan, _history(), WINDOW_80K)
    assert same_plan is plan and same == _history()


def test_main_prefix_without_the_prior_writes_a_full_replacement() -> None:
    plan = _incremental()
    assert main_prefix_plan(plan, _history(), WINDOW_80K) is plan
    degraded = main_prefix_plan(plan, _history()[1:], WINDOW_80K)
    assert degraded.mode is SummaryMode.FULL and degraded.target_tokens == merge_target_tokens(WINDOW_80K)


def test_diagnostics_flag_over_budget_output() -> None:
    plan = full_plan(WINDOW_80K)
    big = HANDOFF_SUMMARY_PREFIX + "x" * (plan.budget_tokens * 4)
    diag = summary_diagnostics(plan, SummaryMode.FULL, big, 1.0)
    assert diag["summary_over_budget"] is True and diag["summary_mode"] == "full"
    assert summary_diagnostics(plan, SummaryMode.FULL, PRIOR, 1.0)["summary_over_budget"] is False
