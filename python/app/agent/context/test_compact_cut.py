"""切点选择（非阻断式上下文压缩设计 §4.3 / §4.4）：整段装得下不切、超预算取最小切点、预算极小保留最后一次迭代。"""

from __future__ import annotations

from app.agent.context.compact_cut import is_anchored_model_message, select_cut, tail_token_budget
from app.agent.context.config import COMPACT_RETAINED_TAIL_RATIO
from app.agent.context.tokens import estimate_messages_tokens
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

WINDOW = 20_000
ITERATIONS = 6
ITERATION_CHARS = 3_000


def _history(iterations: int = ITERATIONS, size: int = ITERATION_CHARS) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in range(1, iterations + 1):
        messages += [
            AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {}, "id": f"call-{n}"}]),
            ToolMessage(content=f"result-{n} " + "x" * size, tool_call_id=f"call-{n}", id=f"tool-{n}"),
        ]
    return messages


def _tail_tokens(messages: list[BaseMessage], cut: int) -> int:
    return sum(estimate_messages_tokens([m]) for m in messages[cut:])


def test_no_cut_when_the_whole_history_fits_the_tail_budget() -> None:
    """整段都装得下时切了也只摘要首条消息，换入后消息数不降：交回调用方（自动不启动、手动走同步）。"""
    messages = _history()
    window = estimate_messages_tokens(messages) * 100
    assert estimate_messages_tokens(messages) <= tail_token_budget(window, 1.0, 0)
    assert select_cut(messages, context_window=window, soft_ratio=1.0, reserved_tokens=0) is None


def test_cut_over_budget_is_the_smallest_anchored_iteration_that_fits() -> None:
    messages = _history()
    budget = int(WINDOW * COMPACT_RETAINED_TAIL_RATIO)
    assert estimate_messages_tokens(messages) > budget
    cut = select_cut(messages, context_window=WINDOW, soft_ratio=1.0, reserved_tokens=0)
    assert cut is not None and is_anchored_model_message(messages[cut])
    assert _tail_tokens(messages, cut) <= budget
    previous = max(i for i in range(1, cut) if is_anchored_model_message(messages[i]))
    assert _tail_tokens(messages, previous) > budget


def test_tiny_budget_still_keeps_the_last_iteration() -> None:
    messages = _history()
    cut = select_cut(messages, context_window=WINDOW, soft_ratio=1.0, reserved_tokens=0, tail_cap=1)
    assert messages[cut].id == f"lc_run--{ITERATIONS}"
    # 单次迭代、预算放不下：整段装不下，仍保留这次迭代、只摘要它之前的内容。
    single = _history(iterations=1, size=ITERATION_CHARS)
    assert select_cut(single, context_window=WINDOW, soft_ratio=1.0, reserved_tokens=0, tail_cap=1) == 1


def test_tail_cap_overrides_the_ratio_cap_but_not_the_soft_line() -> None:
    assert tail_token_budget(WINDOW, 1.0, 0, tail_cap=500) == 500
    # 覆盖值只能更小地收紧：仍受「摘要预留后落在软线下」约束。
    assert tail_token_budget(WINDOW, 0.5, int(WINDOW * 0.5) - 200, tail_cap=500) == 200
    assert tail_token_budget(WINDOW, 1.0, 0) == int(WINDOW * COMPACT_RETAINED_TAIL_RATIO)
