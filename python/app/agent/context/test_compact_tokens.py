"""压缩前后整段上下文的 token 口径，与扣掉固定开销后的后台切点（非阻断式上下文压缩设计 §4.4）。

固定开销 = 节点入口用量（含 system 与工具定义）− 全部消息估算；尾部预算扣掉它，换入后整段落在软线以下。
"""

from __future__ import annotations

import asyncio

from app.agent.context import background_compact as bg
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX, CompactResult, compact_conversation
from app.agent.context.compact_cut import is_anchored_model_message, select_cut, tail_token_budget, take_snapshot
from app.agent.context.compact_tokens import context_tokens_after, fixed_overhead_tokens
from app.agent.context.config import (
    AUTOCOMPACT_TRIGGER_RATIO,
    BACKGROUND_COMPACT_SOFT_RATIO,
    COMPACT_SPLICE_RESERVED_TOKENS,
    COMPACT_SPLICE_SUMMARY_RESERVED_TOKENS,
)
from app.agent.context.tokens import CHARS_PER_TOKEN, estimate_messages_tokens
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

MODEL = "model-a"
# 实测：80k 窗口，system + 工具定义约 3.7 万 token，软线 56k、硬线 68k。
SMALL_WINDOW = 80_000
FIXED_TOKENS = 37_000
ITERATION_CHARS = 4_500
SMALL_ITERATIONS = 16
SUMMARY = "<handoff_state>\n1. User Goal: ship it\n</handoff_state>"


def _history(iterations: int, size: int) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in range(1, iterations + 1):
        messages += [
            AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {}, "id": f"call-{n}"}]),
            ToolMessage(content=f"result-{n} " + "x" * size, tool_call_id=f"call-{n}", id=f"tool-{n}"),
        ]
    return messages


def _summary_at_reserved_size() -> HumanMessage:
    """按摘要预留写满的摘要消息：回归用例取最坏情况。"""
    return HumanMessage(
        content=SUMMARY_HANDOFF_PREFIX + "s" * (COMPACT_SPLICE_SUMMARY_RESERVED_TOKENS * CHARS_PER_TOKEN)
    )


def test_fixed_overhead_is_usage_minus_messages_and_never_negative() -> None:
    messages = _history(2, 300)
    estimated = estimate_messages_tokens(messages)
    assert fixed_overhead_tokens(estimated + FIXED_TOKENS, messages) == FIXED_TOKENS
    # 没有可靠用量（未知、或低于消息估算）退回只算消息的口径。
    assert fixed_overhead_tokens(None, messages) == 0
    assert fixed_overhead_tokens(0, messages) == 0
    assert fixed_overhead_tokens(estimated - 1, messages) == 0
    after = [HumanMessage(content="summary")]
    assert context_tokens_after(estimated + FIXED_TOKENS, messages, after) == FIXED_TOKENS + estimate_messages_tokens(
        after
    )


def test_large_fixed_overhead_shrinks_the_tail_and_keeps_at_least_the_last_iteration() -> None:
    messages = _history(SMALL_ITERATIONS, ITERATION_CHARS)
    soft = BACKGROUND_COMPACT_SOFT_RATIO
    kwargs = {"context_window": SMALL_WINDOW, "soft_ratio": soft, "reserved_tokens": COMPACT_SPLICE_RESERVED_TOKENS}
    wide = select_cut(messages, **kwargs)
    narrow = select_cut(messages, **kwargs, fixed_tokens=FIXED_TOKENS)
    assert wide is not None and narrow is not None and narrow > wide
    budget = tail_token_budget(SMALL_WINDOW, soft, COMPACT_SPLICE_RESERVED_TOKENS, fixed_tokens=FIXED_TOKENS)
    assert budget == int(SMALL_WINDOW * soft) - COMPACT_SPLICE_RESERVED_TOKENS - FIXED_TOKENS
    assert estimate_messages_tokens(messages[narrow:]) <= budget
    # 固定开销吃满软线：预算为 0，仍保留最后一次迭代（最小单位，不拆工具调用与结果）。
    starved = select_cut(messages, **kwargs, fixed_tokens=SMALL_WINDOW)
    assert starved == len(messages) - 2
    assert is_anchored_model_message(messages[starved])


def test_80k_window_with_37k_fixed_overhead_lands_below_the_soft_line() -> None:
    """回归：未扣固定开销时尾部给到窗口 15%（12k），换入后仍在软线之上，再读一段大文件就撞硬线。"""
    messages = _history(SMALL_ITERATIONS, ITERATION_CHARS)
    tokens_before = FIXED_TOKENS + estimate_messages_tokens(messages)
    soft = int(SMALL_WINDOW * BACKGROUND_COMPACT_SOFT_RATIO)
    hard = int(SMALL_WINDOW * AUTOCOMPACT_TRIGGER_RATIO)
    assert soft <= tokens_before < hard
    cut = select_cut(
        messages,
        context_window=SMALL_WINDOW,
        soft_ratio=BACKGROUND_COMPACT_SOFT_RATIO,
        reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS,
        fixed_tokens=fixed_overhead_tokens(tokens_before, messages),
    )
    assert cut is not None
    result = CompactResult(summary_msg=_summary_at_reserved_size(), summary_text="s", messages_compacted=cut)
    spliced = [result.summary_msg, *messages[cut:]]
    replaced = bg.with_spliced_context_tokens(result, messages, spliced, tokens_before)
    assert replaced.tokens_before == tokens_before
    assert replaced.tokens_after == FIXED_TOKENS + estimate_messages_tokens(spliced)
    assert replaced.tokens_after < soft
    # 旧口径（不扣固定开销）保留的尾部更大。
    old_cut = select_cut(
        messages,
        context_window=SMALL_WINDOW,
        soft_ratio=BACKGROUND_COMPACT_SOFT_RATIO,
        reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS,
    )
    assert old_cut is not None and old_cut < cut


class _LLM:
    async def ainvoke(self, _messages, config=None):
        return AIMessage(content=SUMMARY)


class _Engine:
    async def get_model(self, _model_id):
        return _LLM()


def test_background_splice_has_no_duplicates_or_losses_and_reports_whole_context() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history(SMALL_ITERATIONS, ITERATION_CHARS)
        tokens_before = FIXED_TOKENS + estimate_messages_tokens(messages)
        job = bg.start_background_compact(
            registry,
            "ns",
            messages,
            state={},
            engine=_Engine(),
            model_id=MODEL,
            context_window=SMALL_WINDOW,
            hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
            tokens_before=tokens_before,
        )
        assert job is not None
        registry.confirm_anchor("ns", job.snapshot.compaction_id)
        await asyncio.wait({job.task}, timeout=1)
        cut = job.snapshot.cut
        assert job.result is not None and job.result.messages_compacted == cut
        grown = [*messages, *_history(SMALL_ITERATIONS + 1, 10)[-2:]]
        grown_tokens = tokens_before + estimate_messages_tokens(grown[len(messages) :])
        outcome = bg.splice_ready(
            registry,
            "ns",
            grown,
            state={},
            skill_registry=None,
            model_id=MODEL,
            context_window=SMALL_WINDOW,
            context_tokens=grown_tokens,
        )
        assert outcome is not None and outcome.messages is not None and outcome.result is not None
        # 摘要覆盖 messages[:cut]，其后与 messages[cut:] 逐条一致。
        assert outcome.messages[0].content.startswith(SUMMARY_HANDOFF_PREFIX)
        assert outcome.messages[1:] == grown[cut:]
        assert outcome.messages_retained == len(grown) - cut
        assert outcome.result.tokens_before == grown_tokens
        assert outcome.result.tokens_after == FIXED_TOKENS + estimate_messages_tokens(outcome.messages)

    asyncio.run(_scenario())


def test_splice_without_reliable_usage_falls_back_to_messages_only() -> None:
    messages = _history(SMALL_ITERATIONS, ITERATION_CHARS)
    result = CompactResult(summary_msg=HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "s"), summary_text="s")
    snapshot = take_snapshot(messages, 3, model_id=MODEL, context_window=SMALL_WINDOW)
    spliced = [result.summary_msg, *messages[snapshot.cut :]]
    replaced = bg.with_spliced_context_tokens(result, messages, spliced, None)
    assert replaced.tokens_before == estimate_messages_tokens(messages)
    assert replaced.tokens_after == estimate_messages_tokens(spliced)


def test_sync_compaction_reports_whole_context_before_and_after() -> None:
    messages = _history(SMALL_ITERATIONS, ITERATION_CHARS)
    tokens_before = FIXED_TOKENS + estimate_messages_tokens(messages)
    result = asyncio.run(
        compact_conversation(
            messages,
            _Engine(),
            state={},
            model_id=MODEL,
            context_window=SMALL_WINDOW,
            context_tokens_before=tokens_before,
        )
    )
    assert not result.failed and result.summary_msg is not None
    assert result.tokens_before == tokens_before
    assert result.tokens_after == FIXED_TOKENS + estimate_messages_tokens([result.summary_msg, *result.attachments])
