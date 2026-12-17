"""V7-1 (a)：自动后台整理给在途增长留余量，换入时尾部（启动时的尾部 + 摘要期间新增）不超出落点预算。

全部走真实的 ``start_background_compact`` / ``select_cut`` / ``splice_job``：断言的是换入后实际保留的消息，
预算按 ``tail_token_budget`` 独立计算，不用自造的固定值互相抵消。
"""

from __future__ import annotations

import asyncio

from app.agent.context import background_compact as bg
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX
from app.agent.context.compact_cut import last_iteration_tokens, select_cut, tail_token_budget
from app.agent.context.compact_tokens import summed_message_tokens
from app.agent.context.config import (
    AUTOCOMPACT_TRIGGER_RATIO,
    COMPACT_SPLICE_RESERVED_TOKENS,
    background_soft_ratio,
    background_target_ratio,
)
from app.agent.context.tokens import scaled_estimate_tokens
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

NS = "ns-growth"
MODEL = "model-a"
MID_WINDOW = 128_000
SMALL_WINDOW = 80_000
COMMON_FIXED = 38_000
SMALL_FIXED = 38_500
ITERATION_CHARS = 9_000
#: 单次迭代的工具结果比整个尾部预算还大（大文件分段读）。
HUGE_ITERATION_CHARS = 60_000
ITERATIONS = 40
TARGET = background_target_ratio(AUTOCOMPACT_TRIGGER_RATIO)


def _iteration(n: int, size: int = ITERATION_CHARS) -> list[BaseMessage]:
    return [
        AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {}, "id": f"call-{n}"}]),
        ToolMessage(content=f"result-{n} " + "x" * size, tool_call_id=f"call-{n}", id=f"tool-{n}"),
    ]


def _history(iterations: int = ITERATIONS, size: int = ITERATION_CHARS) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in range(1, iterations + 1):
        messages += _iteration(n, size)
    return messages


class _LLM:
    async def ainvoke(self, _messages, config=None):
        return AIMessage(content="<handoff_state>ok</handoff_state>")


class _Engine:
    async def get_model(self, _model_id):
        return _LLM()


def _start(registry: bg.BackgroundCompactRegistry, messages: list[BaseMessage], window: int, fixed: int, **kw):
    return bg.start_background_compact(
        registry,
        NS,
        messages,
        state={},
        engine=_Engine(),
        model_id=MODEL,
        context_window=window,
        hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
        tokens_before=fixed + scaled_estimate_tokens(messages),
        **kw,
    )


async def _splice(registry: bg.BackgroundCompactRegistry, job, grown: list[BaseMessage], window: int):
    await asyncio.wait({job.task}, timeout=1)
    assert registry.confirm_anchor(NS, job.snapshot.compaction_id)
    ready = registry.take_ready(NS)
    assert ready is job
    return bg.splice_job(registry, ready, grown, state={}, skill_registry=None, model_id=MODEL, context_window=window)


def test_tail_with_in_flight_growth_stays_within_the_target_budget() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history()
        job = _start(registry, messages, MID_WINDOW, COMMON_FIXED)
        assert job is not None and job.snapshot.message_count == len(messages)
        # 摘要期间主循环又跑了一次同等规模的迭代。
        in_flight = _iteration(ITERATIONS + 1)
        grown = [*messages, *in_flight]
        outcome = await _splice(registry, job, grown, MID_WINDOW)
        assert outcome is not None and outcome.messages is not None

        cut = job.snapshot.cut
        budget = tail_token_budget(MID_WINDOW, TARGET, COMPACT_SPLICE_RESERVED_TOKENS, fixed_tokens=COMMON_FIXED)
        assert budget > 0
        # 换入时的真实尾部 = 启动时的尾部 + 在途增长，整体仍在落点预算以内。
        assert summed_message_tokens(grown[cut:], 1.0) <= budget
        # 在途增长原样保留在末尾；启动时的尾部同样原样保留。
        assert outcome.messages[0].content.startswith(SUMMARY_HANDOFF_PREFIX)
        assert outcome.messages[-len(in_flight) :] == in_flight
        assert outcome.messages[1:] == grown[cut:]
        assert grown[cut : job.snapshot.message_count] == messages[cut:]

        # 对照：不留在途余量的旧口径，同样的增长换入后会超出预算（证明本测试不是自证）。
        old_cut = select_cut(
            messages,
            context_window=MID_WINDOW,
            soft_ratio=TARGET,
            reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS,
            fixed_tokens=COMMON_FIXED,
        )
        assert old_cut is not None and old_cut < cut
        assert summed_message_tokens(grown[old_cut:], 1.0) > budget

    asyncio.run(_scenario())


def test_growth_reserve_never_makes_the_budget_negative_or_skips_compaction() -> None:
    """80k 窗口固定开销已吃满落点：再扣在途余量预算也只是 0，仍保留最后一次迭代并照常启动。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history(ITERATIONS, ITERATION_CHARS)
        growth = last_iteration_tokens(messages)
        assert growth > 0
        assert (
            tail_token_budget(SMALL_WINDOW, TARGET, COMPACT_SPLICE_RESERVED_TOKENS + growth, fixed_tokens=SMALL_FIXED)
            == 0
        )
        job = _start(registry, messages, SMALL_WINDOW, SMALL_FIXED)
        assert job is not None and job.snapshot.cut == len(messages) - 2
        registry.cancel(NS)

    asyncio.run(_scenario())


def test_single_iteration_larger_than_the_budget_still_compacts() -> None:
    """最近一次迭代本身就超出预算：余量把预算扣到 0，切点退到最后一次迭代，而不是放弃整理。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = [*_history(ITERATIONS), *_iteration(ITERATIONS + 1, HUGE_ITERATION_CHARS)]
        growth = last_iteration_tokens(messages)
        budget = tail_token_budget(MID_WINDOW, TARGET, COMPACT_SPLICE_RESERVED_TOKENS, fixed_tokens=COMMON_FIXED)
        assert growth > budget
        job = _start(registry, messages, MID_WINDOW, COMMON_FIXED)
        assert job is not None and job.snapshot.cut == len(messages) - 2
        registry.cancel(NS)

    asyncio.run(_scenario())


def test_manual_compaction_does_not_reserve_growth() -> None:
    """手动压缩启动后本轮即结束，没有在途增长：切点只按 ``tail_cap`` 与软线选，与不扣余量的口径一致。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history()
        cap = tail_token_budget(MID_WINDOW, TARGET, COMPACT_SPLICE_RESERVED_TOKENS, fixed_tokens=COMMON_FIXED)
        job = _start(registry, messages, MID_WINDOW, COMMON_FIXED, tail_cap=cap)
        assert job is not None
        expected = select_cut(
            messages,
            context_window=MID_WINDOW,
            soft_ratio=background_soft_ratio(AUTOCOMPACT_TRIGGER_RATIO),
            reserved_tokens=COMPACT_SPLICE_RESERVED_TOKENS,
            tail_cap=cap,
            fixed_tokens=COMMON_FIXED,
        )
        assert job.snapshot.cut == expected
        registry.cancel(NS)

    asyncio.run(_scenario())
