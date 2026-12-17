"""字符估算的会话校准（token_calibration）：不自证的回归——「真实用量」按约 1.1 字符 / token 独立算出，
不由 ``estimate_messages_tokens`` 反推，偏差不会自相抵消。

实测：同步压缩卡片 after 58,111、真实 40,812；中文工具结果约 1.1 字符 / token，按 3 字符 / token 估算低估约 2.7 倍。
"""

from __future__ import annotations

import math

import pytest

from app.agent.context import token_calibration as tc
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX
from app.agent.context.compact_cut import select_cut
from app.agent.context.compact_tokens import calibration_diagnostics, context_tokens_after, fixed_overhead_tokens
from app.agent.context.config import (
    COMPACT_SPLICE_RESERVED_TOKENS,
    TOKEN_ESTIMATE_DEFAULT_RATIO,
    TOKEN_ESTIMATE_EWMA_ALPHA,
    TOKEN_ESTIMATE_MAX_RATIO,
    TOKEN_ESTIMATE_MIN_RATIO,
    TOKEN_ESTIMATE_MIN_SAMPLE_TOKENS,
    TOKEN_ESTIMATE_SEED_CAPACITY,
    TOKEN_ESTIMATE_STATE_KEY,
)
from app.agent.context.tokens import (
    PER_MESSAGE_OVERHEAD,
    estimate_messages_tokens,
    scaled_estimate_tokens,
    token_count_with_estimation,
)
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

MODEL = "model-a"
OTHER_MODEL = "model-b"
NAMESPACE = "thread-cal"
#: system + 工具定义的真实 token（与 80k 窗口实测同量级）。
FIXED = 37_000
#: 中文工具结果实测的字符 / token。
REAL_CHARS_PER_TOKEN = 1.1
#: 一次迭代的中文工具结果字符数（约 2.7k 真实 token）。
TOOL_RESULT_CHARS = 3_000
SUMMARY_CHARS = 2_400
ITERATIONS = 12
#: after 与真实值的允许偏差（比例）：PER_MESSAGE_OVERHEAD、工具调用 JSON 等英文部分会带来少量误差。
TOLERANCE = 0.03
_CJK = "定位登录接口的重试逻辑并核对返回码与日志字段"


def _cjk(chars: int) -> str:
    return (_CJK * (chars // len(_CJK) + 1))[:chars]


def _real_tokens(messages: list[BaseMessage]) -> int:
    """独立的「真实 tokenizer」：按 1.1 字符 / token，与估算器的 3 字符 / token 无关。"""
    total = 0
    for message in messages:
        chars = len(message.content) if isinstance(message.content, str) else 0
        for call in getattr(message, "tool_calls", None) or []:
            chars += len(call["name"]) + len(str(call["args"]))
        total += math.ceil(chars / REAL_CHARS_PER_TOKEN) + PER_MESSAGE_OVERHEAD
    return total


def _call(n: int) -> AIMessage:
    return AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {"q": "登录"}, "id": f"c{n}"}])


def _result(n: int) -> ToolMessage:
    return ToolMessage(content=_cjk(TOOL_RESULT_CHARS), tool_call_id=f"c{n}", id=f"t{n}")


def _usage(sent: list[BaseMessage], response: BaseMessage) -> dict[str, int]:
    return {"input_tokens": FIXED + _real_tokens(sent), "output_tokens": _real_tokens([response])}


def _run_requests(iterations: int, state: dict | None = None) -> tuple[list[BaseMessage], dict]:
    """模拟一轮里的多次主请求：每次请求发出历史、收到工具调用回复、追加工具结果；返回历史与 state。"""
    state = dict(state or {})
    history: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in range(1, iterations + 1):
        response = _call(n)
        update = {"last_api_usage": _usage(history, response), "last_usage_message_index": len(history)}
        tc.record_calibration(update, state, history, model_id=MODEL, compacted=False, namespace=NAMESPACE)
        state.update(update)
        history += [response, _result(n)]
    return history, state


@pytest.fixture(autouse=True)
def _clean_seeds():
    tc.clear_seeds()
    yield
    tc.clear_seeds()


def test_two_anchors_converge_to_the_real_chars_per_token() -> None:
    _, state = _run_requests(2)
    ratio = tc.calibrated_ratio(state, MODEL)
    sample = (_real_tokens([_call(1), _result(1)])) / estimate_messages_tokens([_call(1), _result(1)])
    assert ratio == pytest.approx(sample)
    assert ratio > 2.5
    assert state[TOKEN_ESTIMATE_STATE_KEY][tc.CALIBRATION_SAMPLES] == 1


def test_calibrated_after_matches_the_real_post_compact_context() -> None:
    """同步压缩：after 与「FIXED + 真实压缩后消息」的偏差在容差内；不校准时虚高 30% 以上（复现 58k vs 41k）。"""
    history, state = _run_requests(ITERATIONS)
    tokens_before = FIXED + _real_tokens(history)
    summary = HumanMessage(content=SUMMARY_HANDOFF_PREFIX + _cjk(SUMMARY_CHARS))
    real_after = FIXED + _real_tokens([summary])
    ratio = tc.resolve_ratio(state, MODEL, NAMESPACE)
    after = context_tokens_after(tokens_before, history, [summary], ratio)
    assert abs(after - real_after) <= real_after * TOLERANCE
    assert abs(fixed_overhead_tokens(tokens_before, history, ratio) - FIXED) <= FIXED * TOLERANCE
    uncalibrated = context_tokens_after(tokens_before, history, [summary])
    assert uncalibrated > real_after * 1.3
    diagnostics = calibration_diagnostics(tokens_before, history, ratio)
    assert diagnostics["messages_estimate_raw"] == estimate_messages_tokens(history)
    assert diagnostics["messages_estimate_calibrated"] > diagnostics["messages_estimate_raw"]
    assert diagnostics["fixed_overhead_tokens"] == fixed_overhead_tokens(tokens_before, history, ratio)


def test_anchor_plus_new_messages_uses_the_calibrated_estimate() -> None:
    history, state = _run_requests(ITERATIONS)
    ratio = tc.resolve_ratio(state, MODEL, NAMESPACE)
    counted = token_count_with_estimation(history, state["last_api_usage"], state["last_usage_message_index"], ratio)
    real = FIXED + _real_tokens(history)
    assert abs(counted - real) <= real * TOLERANCE


def test_tail_budget_is_not_starved_by_an_inflated_overhead() -> None:
    """切点：校准后的固定开销接近真实值，尾部按真实 token 不超预算；不校准时固定开销虚高、预算被多扣。"""
    history, state = _run_requests(ITERATIONS)
    tokens_before = FIXED + _real_tokens(history)
    ratio = tc.resolve_ratio(state, MODEL, NAMESPACE)
    window = 200_000
    kwargs = {"context_window": window, "soft_ratio": 0.7, "reserved_tokens": COMPACT_SPLICE_RESERVED_TOKENS}
    inflated = fixed_overhead_tokens(tokens_before, history)
    calibrated = fixed_overhead_tokens(tokens_before, history, ratio)
    assert inflated - calibrated > FIXED // 2
    cut = select_cut(history, **kwargs, fixed_tokens=calibrated, ratio=ratio)
    assert cut is not None
    assert FIXED + _real_tokens(history[cut:]) <= int(window * 0.7) - COMPACT_SPLICE_RESERVED_TOKENS


def test_no_samples_falls_back_to_the_current_behaviour() -> None:
    messages = [HumanMessage(content=_cjk(TOOL_RESULT_CHARS))]
    assert tc.resolve_ratio({}, MODEL, NAMESPACE) == TOKEN_ESTIMATE_DEFAULT_RATIO
    assert scaled_estimate_tokens(messages, tc.resolve_ratio({}, MODEL, NAMESPACE)) == estimate_messages_tokens(
        messages
    )
    assert context_tokens_after(50_000, messages, messages, TOKEN_ESTIMATE_DEFAULT_RATIO) == context_tokens_after(
        50_000, messages, messages
    )
    # 首次请求只记模型，不采样。
    _, state = _run_requests(1)
    assert state[TOKEN_ESTIMATE_STATE_KEY][tc.CALIBRATION_SAMPLES] == 0
    assert tc.calibrated_ratio(state, MODEL) == TOKEN_ESTIMATE_DEFAULT_RATIO


def test_record_of_another_model_is_not_reused() -> None:
    _, state = _run_requests(3)
    assert tc.calibrated_ratio(state, MODEL) > 2.5
    assert tc.calibrated_ratio(state, OTHER_MODEL) == TOKEN_ESTIMATE_DEFAULT_RATIO
    assert tc.resolve_ratio(state, OTHER_MODEL, NAMESPACE) == TOKEN_ESTIMATE_DEFAULT_RATIO


def test_ewma_blends_and_clamps() -> None:
    ratio, samples = tc.blend(None, 2.0)
    assert (ratio, samples) == (2.0, 1)
    record = {tc.CALIBRATION_MODEL: MODEL, tc.CALIBRATION_RATIO: 2.0, tc.CALIBRATION_SAMPLES: 1}
    ratio, samples = tc.blend(record, 3.0)
    assert ratio == pytest.approx(TOKEN_ESTIMATE_EWMA_ALPHA * 3.0 + (1 - TOKEN_ESTIMATE_EWMA_ALPHA) * 2.0)
    assert samples == 2
    assert tc.blend(None, 100.0)[0] == TOKEN_ESTIMATE_MAX_RATIO
    assert tc.blend(None, 0.01)[0] == TOKEN_ESTIMATE_MIN_RATIO
    assert tc.blend(record, 100.0)[0] <= TOKEN_ESTIMATE_MAX_RATIO
    oversized = {TOKEN_ESTIMATE_STATE_KEY: {tc.CALIBRATION_MODEL: MODEL, tc.CALIBRATION_RATIO: 9}}
    assert tc.calibrated_ratio(oversized, MODEL) == TOKEN_ESTIMATE_MAX_RATIO


def test_small_or_non_text_increments_are_not_sampled() -> None:
    previous = [HumanMessage(content="hi"), AIMessage(content="ok")]
    tiny = [*previous, ToolMessage(content="x" * 30, tool_call_id="c")]
    usage0 = {"input_tokens": FIXED, "output_tokens": 10}
    usage1 = {"input_tokens": FIXED + 500, "output_tokens": 10}
    assert estimate_messages_tokens(tiny[1:]) < TOKEN_ESTIMATE_MIN_SAMPLE_TOKENS
    assert tc.sample_ratio(usage0, 1, usage1, tiny) is None
    image = HumanMessage(content=[{"type": "text", "text": _cjk(TOOL_RESULT_CHARS)}, {"type": "image", "data": "..."}])
    assert tc.sample_ratio(usage0, 1, {"input_tokens": FIXED + 9_000}, [*previous, image]) is None
    big = [*previous, _result(1)]
    # 用量没增（换了更短的 system、缓存口径抖动）不采样。
    assert tc.sample_ratio(usage0, 1, usage0, big) is None
    # 摘要请求不写 last_api_usage：没有上一锚点就不采样。
    assert tc.sample_ratio(None, -1, usage1, big) is None


def test_prompt_delta_ignores_output_and_reasoning() -> None:
    usage = {"input_tokens": 1_000, "output_tokens": 300, "reasoning_tokens": 200, "total_tokens": 1_300}
    assert tc.prompt_tokens(usage) == 1_000


def test_compaction_keeps_the_ratio_and_skips_the_sample() -> None:
    history, state = _run_requests(4)
    ratio = tc.calibrated_ratio(state, MODEL)
    compacted_state = {**state, "last_api_usage": {}, "last_usage_message_index": -1}
    update = {"last_api_usage": {"input_tokens": 1, "output_tokens": 1}}
    kept = tc.record_calibration(update, compacted_state, history, model_id=MODEL, compacted=True, namespace=NAMESPACE)
    assert kept == ratio
    assert update[TOKEN_ESTIMATE_STATE_KEY][tc.CALIBRATION_RATIO] == ratio


def test_seed_carries_the_ratio_into_the_next_turn() -> None:
    _, state = _run_requests(3)
    ratio = tc.calibrated_ratio(state, MODEL)
    seed = tc.calibration_seed(NAMESPACE, MODEL)
    assert seed[tc.CALIBRATION_RATIO] == ratio
    # 下一轮 invocation 用种子建 state：没有本轮样本时仍按收敛的比例。
    assert tc.resolve_ratio({TOKEN_ESTIMATE_STATE_KEY: seed}, MODEL, NAMESPACE) == ratio
    assert tc.resolve_ratio({}, MODEL, NAMESPACE) == ratio
    assert tc.calibration_seed(NAMESPACE, OTHER_MODEL) == {}
    assert tc.calibration_seed("thread-other", MODEL) == {}


def test_seed_lru_evicts_the_least_recently_used(monkeypatch) -> None:
    monkeypatch.setattr(tc, "TOKEN_ESTIMATE_SEED_CAPACITY", 2)
    record = {tc.CALIBRATION_MODEL: MODEL, tc.CALIBRATION_RATIO: 2.0, tc.CALIBRATION_SAMPLES: 1}
    tc._remember_seed("a", MODEL, record)
    tc._remember_seed("b", MODEL, record)
    assert tc.calibration_seed("a", MODEL)  # a 变成最近使用
    tc._remember_seed("c", MODEL, record)
    assert tc.calibration_seed("b", MODEL) == {}
    assert tc.calibration_seed("a", MODEL) and tc.calibration_seed("c", MODEL)
    assert TOKEN_ESTIMATE_SEED_CAPACITY > 2
