"""后台整理的换入落点（非阻断式上下文压缩设计 §4.2）：尾部预算以「目标落点 − 预留 − 固定开销」为上界。

旧口径以软线为上界：80k 窗口、固定开销 38.5k 时换入后 55.4k，只比软线低约 600，再读两三段就撞硬线。
"""

from __future__ import annotations

import asyncio

from app.agent.context import background_compact as bg
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX
from app.agent.context.compact_cut import is_anchored_model_message, select_cut, tail_token_budget
from app.agent.context.compact_tokens import fixed_overhead_tokens
from app.agent.context.config import (
    AUTOCOMPACT_TRIGGER_RATIO,
    BACKGROUND_COMPACT_SOFT_RATIO,
    BACKGROUND_COMPACT_TARGET_RATIO,
    COMPACT_RETAINED_TAIL_RATIO,
    COMPACT_SPLICE_RESERVED_TOKENS,
    COMPACT_SPLICE_SUMMARY_RESERVED_TOKENS,
    COMPLEX_AUTOCOMPACT_TRIGGER_RATIO,
    COMPLEX_BACKGROUND_COMPACT_SOFT_RATIO,
    COMPLEX_BACKGROUND_COMPACT_TARGET_RATIO,
    background_soft_ratio,
    background_target_ratio,
)
from app.agent.context.tokens import CHARS_PER_TOKEN, scaled_estimate_tokens
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

MODEL = "model-a"
#: 联调实测：80k 窗口、system + 工具定义约 38.5k。
SMALL_WINDOW = 80_000
SMALL_FIXED = 38_500
MID_WINDOW = 128_000
LARGE_WINDOW = 200_000
COMMON_FIXED = 38_000
#: 用户拍板的落点区间上沿。
TARGET_UPPER_RATIO = 0.55
#: 压缩提示词要求的摘要长度（约 4k token）。
SUMMARY_PROMPT_TOKENS = 4_000
SMALL_ITERATION_CHARS = 3_000
ITERATION_CHARS = 9_000
ITERATIONS = 40
#: 中文工具结果实测的校准比例。
CJK_RATIO = 2.7


def _history(iterations: int, size: int) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in range(1, iterations + 1):
        messages += [
            AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {}, "id": f"call-{n}"}]),
            ToolMessage(content=f"result-{n} " + "x" * size, tool_call_id=f"call-{n}", id=f"tool-{n}"),
        ]
    return messages


def _summary(tokens: int) -> HumanMessage:
    return HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "s" * (tokens * CHARS_PER_TOKEN))


def _auto_cut(messages: list[BaseMessage], window: int, fixed: int, ratio: float = 1.0) -> int | None:
    return select_cut(
        messages,
        context_window=window,
        soft_ratio=background_target_ratio(AUTOCOMPACT_TRIGGER_RATIO),
        reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS,
        fixed_tokens=fixed,
        ratio=ratio,
    )


def _landing(fixed: int, summary: HumanMessage, tail: list[BaseMessage], ratio: float = 1.0) -> int:
    return fixed + scaled_estimate_tokens([summary, *tail], ratio)


def test_target_lines_sit_below_soft_lines_with_the_same_gap() -> None:
    assert background_target_ratio(AUTOCOMPACT_TRIGGER_RATIO) == BACKGROUND_COMPACT_TARGET_RATIO
    assert background_target_ratio(COMPLEX_AUTOCOMPACT_TRIGGER_RATIO) == COMPLEX_BACKGROUND_COMPACT_TARGET_RATIO
    main_gap = BACKGROUND_COMPACT_SOFT_RATIO - BACKGROUND_COMPACT_TARGET_RATIO
    complex_gap = COMPLEX_BACKGROUND_COMPACT_SOFT_RATIO - COMPLEX_BACKGROUND_COMPACT_TARGET_RATIO
    assert round(main_gap, 6) == round(complex_gap, 6) > 0
    # 自定义硬线（子代理等）按间距推出，不高于软线、不为负。
    for hard in (0.9, 0.5, 0.2, 0.0):
        target = background_target_ratio(hard)
        assert 0.0 <= target <= background_soft_ratio(hard)


def test_80k_window_with_38k_fixed_falls_back_to_the_last_iteration_and_lands_within_55_percent() -> None:
    """固定开销已吃满目标落点：预算兜底为 0，只留最后一次迭代；摘要按提示词约 4k 时落点 ≤ 55%。"""
    budget = tail_token_budget(
        SMALL_WINDOW, BACKGROUND_COMPACT_TARGET_RATIO, COMPACT_SPLICE_RESERVED_TOKENS, fixed_tokens=SMALL_FIXED
    )
    assert budget == 0
    messages = _history(ITERATIONS, SMALL_ITERATION_CHARS)
    cut = _auto_cut(messages, SMALL_WINDOW, SMALL_FIXED)
    assert cut == len(messages) - 2 and is_anchored_model_message(messages[cut])
    landing = _landing(SMALL_FIXED, _summary(SUMMARY_PROMPT_TOKENS), messages[cut:])
    assert landing <= SMALL_WINDOW * TARGET_UPPER_RATIO
    # 旧口径（软线为上界）保留的尾部不会更少。
    old = select_cut(
        messages,
        context_window=SMALL_WINDOW,
        soft_ratio=BACKGROUND_COMPACT_SOFT_RATIO,
        reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS,
        fixed_tokens=SMALL_FIXED,
    )
    assert old is not None and old <= cut


def test_mid_and_large_windows_land_at_about_half_even_with_a_full_summary() -> None:
    for window in (MID_WINDOW, LARGE_WINDOW):
        messages = _history(ITERATIONS, ITERATION_CHARS)
        cut = _auto_cut(messages, window, COMMON_FIXED)
        assert cut is not None
        # 摘要按预留写满（最坏情况），附件预留另算在 16k 里：落点不超过 50%。
        worst = _landing(COMMON_FIXED, _summary(COMPACT_SPLICE_SUMMARY_RESERVED_TOKENS), messages[cut:])
        assert worst <= window * BACKGROUND_COMPACT_TARGET_RATIO
    # 128k：目标落点比 15% 封顶更紧，尾部比旧口径少；换入后离软线约 20 个点。
    messages = _history(ITERATIONS, ITERATION_CHARS)
    new_budget = tail_token_budget(
        MID_WINDOW, BACKGROUND_COMPACT_TARGET_RATIO, COMPACT_SPLICE_RESERVED_TOKENS, fixed_tokens=COMMON_FIXED
    )
    assert (
        new_budget == int(MID_WINDOW * BACKGROUND_COMPACT_TARGET_RATIO) - COMPACT_SPLICE_RESERVED_TOKENS - COMMON_FIXED
    )
    old_cut = select_cut(
        messages,
        context_window=MID_WINDOW,
        soft_ratio=BACKGROUND_COMPACT_SOFT_RATIO,
        reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS,
        fixed_tokens=COMMON_FIXED,
    )
    new_cut = _auto_cut(messages, MID_WINDOW, COMMON_FIXED)
    assert old_cut is not None and new_cut is not None and new_cut > old_cut
    # 200k：15% 封顶仍是最紧的上限，其它上限不变。
    assert tail_token_budget(
        LARGE_WINDOW, BACKGROUND_COMPACT_TARGET_RATIO, COMPACT_SPLICE_RESERVED_TOKENS, fixed_tokens=COMMON_FIXED
    ) == int(LARGE_WINDOW * COMPACT_RETAINED_TAIL_RATIO)


def test_calibrated_estimate_keeps_the_landing_under_the_target() -> None:
    """尾部与固定开销同用校准后口径：中文结果按 2.7 倍估算时落点仍在 50% 以内。"""
    messages = _history(ITERATIONS, ITERATION_CHARS)
    tokens_before = COMMON_FIXED + scaled_estimate_tokens(messages, CJK_RATIO)
    fixed = fixed_overhead_tokens(tokens_before, messages, CJK_RATIO)
    assert fixed == COMMON_FIXED
    cut = _auto_cut(messages, LARGE_WINDOW, fixed, CJK_RATIO)
    assert cut is not None
    summary = _summary(COMPACT_SPLICE_SUMMARY_RESERVED_TOKENS)
    worst = COMMON_FIXED + scaled_estimate_tokens([summary], 1.0) + scaled_estimate_tokens(messages[cut:], CJK_RATIO)
    assert worst <= LARGE_WINDOW * BACKGROUND_COMPACT_TARGET_RATIO


def test_fixed_overhead_beyond_the_window_never_goes_negative() -> None:
    assert (
        tail_token_budget(
            SMALL_WINDOW, BACKGROUND_COMPACT_TARGET_RATIO, COMPACT_SPLICE_RESERVED_TOKENS, fixed_tokens=SMALL_WINDOW * 2
        )
        == 0
    )
    assert tail_token_budget(SMALL_WINDOW, 0.0, COMPACT_SPLICE_RESERVED_TOKENS) == 0
    messages = _history(3, SMALL_ITERATION_CHARS)
    cut = _auto_cut(messages, SMALL_WINDOW, SMALL_WINDOW * 2)
    assert cut == len(messages) - 2


class _LLM:
    async def ainvoke(self, _messages, config=None):
        return AIMessage(content="<handoff_state>ok</handoff_state>")


class _Engine:
    async def get_model(self, _model_id):
        return _LLM()


def test_auto_background_start_uses_the_target_line() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history(ITERATIONS, ITERATION_CHARS)
        tokens_before = COMMON_FIXED + scaled_estimate_tokens(messages)
        job = bg.start_background_compact(
            registry,
            "ns",
            messages,
            state={},
            engine=_Engine(),
            model_id=MODEL,
            context_window=MID_WINDOW,
            hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
            tokens_before=tokens_before,
        )
        assert job is not None
        # V7：自动整理再给在途增长留出最近一次迭代的量（见 test_compact_in_flight_growth.py）。
        growth = scaled_estimate_tokens(messages[-1:]) + scaled_estimate_tokens(messages[-2:-1])
        expected = select_cut(
            messages,
            context_window=MID_WINDOW,
            soft_ratio=background_target_ratio(AUTOCOMPACT_TRIGGER_RATIO),
            reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS + growth,
            fixed_tokens=COMMON_FIXED,
        )
        assert job.snapshot.cut == expected
        assert expected is not None and expected >= _auto_cut(messages, MID_WINDOW, COMMON_FIXED)
        registry.cancel("ns")

    asyncio.run(_scenario())
