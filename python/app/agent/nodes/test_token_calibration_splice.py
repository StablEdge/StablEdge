"""换入后的硬线判断用校准后的整段用量（token_calibration）。

dev 日志实证：后台换入 outcome=applied 后 47ms 被判仍超硬线、强制再同步压缩一次，后台摘要白做。原因是字符估算
低估中文约 2.7 倍，被压掉的那段历史的低估量全部留在固定开销里。这里「真实用量」按约 1.1 字符 / token 独立算出。
"""

from __future__ import annotations

import asyncio
import math

import pytest

from app.agent.context import background_compact as bg
from app.agent.context import token_calibration as tc
from app.agent.context.background_compact_constants import COMPACT_PAYLOAD_COMPACTION_ID
from app.agent.context.compact import COMPACT_PAYLOAD_TOKENS_AFTER, SUMMARY_HANDOFF_PREFIX
from app.agent.context.config import AUTOCOMPACT_TRIGGER_RATIO, TOKEN_ESTIMATE_STATE_KEY
from app.agent.context.tokens import PER_MESSAGE_OVERHEAD
from app.agent.nodes import agent_node_background_compact as stage_mod
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from app.runtime.context import current_thread_id

MODEL = "model-a"
NAMESPACE = "thread-cal-splice"
WINDOW = 100_000
HARD = int(WINDOW * AUTOCOMPACT_TRIGGER_RATIO)
FIXED = 37_000
REAL_CHARS_PER_TOKEN = 1.1
TOOL_RESULT_CHARS = 3_000
#: 启动后台任务时的迭代数（整段落在软线与硬线之间）与换入前又跑的迭代数（越过硬线）。
START_ITERATIONS = 14
GROWN_ITERATIONS = 8
SUMMARY_CHARS = 2_400
_CJK = "定位登录接口的重试逻辑并核对返回码与日志字段"


def _cjk(chars: int) -> str:
    return (_CJK * (chars // len(_CJK) + 1))[:chars]


SUMMARY = "<handoff_state>\n" + _cjk(SUMMARY_CHARS) + "\n</handoff_state>"


def _real_tokens(messages: list[BaseMessage]) -> int:
    total = 0
    for message in messages:
        chars = len(message.content) if isinstance(message.content, str) else 0
        for call in getattr(message, "tool_calls", None) or []:
            chars += len(call["name"]) + len(str(call["args"]))
        total += math.ceil(chars / REAL_CHARS_PER_TOKEN) + PER_MESSAGE_OVERHEAD
    return total


def _iteration(n: int) -> list[BaseMessage]:
    return [
        AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {"q": "登录"}, "id": f"c{n}"}]),
        ToolMessage(content=_cjk(TOOL_RESULT_CHARS), tool_call_id=f"c{n}", id=f"t{n}"),
    ]


def _history(iterations: int) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in range(1, iterations + 1):
        messages += _iteration(n)
    return messages


def _calibrated_state() -> dict:
    """两次相邻主请求的真实用量喂出比例（与 ``_finalize_agent_usage`` 同一入口）。"""
    state: dict = {"surface": "local"}
    history = _history(1)[:1]
    for n in (1, 2, 3):
        response = _iteration(n)[0]
        usage = {"input_tokens": FIXED + _real_tokens(history), "output_tokens": _real_tokens([response])}
        update = {"last_api_usage": usage, "last_usage_message_index": len(history)}
        tc.record_calibration(update, state, history, model_id=MODEL, compacted=False, namespace=NAMESPACE)
        state.update(update)
        history += _iteration(n)
    return {"surface": "local", TOKEN_ESTIMATE_STATE_KEY: state[TOKEN_ESTIMATE_STATE_KEY]}


class _LLM:
    async def ainvoke(self, _messages, config=None):
        return AIMessage(content=SUMMARY)


class _Engine:
    async def get_model(self, _model_id):
        return _LLM()


async def _emit_confirming(registry: bg.BackgroundCompactRegistry):
    async def _emit(name, payload, _config):
        if COMPACT_PAYLOAD_COMPACTION_ID in payload:
            registry.confirm_anchor(NAMESPACE, payload[COMPACT_PAYLOAD_COMPACTION_ID])

    return _emit


async def _splice_after_hard_line(state: dict) -> tuple[stage_mod.BackgroundStage, int]:
    registry = bg.BackgroundCompactRegistry()
    emit = await _emit_confirming(registry)
    kwargs = {"model_id": MODEL, "context_window": WINDOW, "hard_ratio": AUTOCOMPACT_TRIGGER_RATIO, "emit": emit}
    started = _history(START_ITERATIONS)
    await stage_mod.background_compact_stage(
        started, state, _Engine(), None, None, None, tokens=FIXED + _real_tokens(started), registry=registry, **kwargs
    )
    job = registry.get(NAMESPACE)
    assert job is not None
    await asyncio.wait({job.task}, timeout=1)
    grown = _history(START_ITERATIONS + GROWN_ITERATIONS)
    tokens = FIXED + _real_tokens(grown)
    assert tokens >= HARD
    stage = await stage_mod.background_compact_stage(
        grown, state, _Engine(), None, None, None, tokens=tokens, registry=registry, **kwargs
    )
    assert stage.spliced
    real_after = FIXED + _real_tokens(stage.messages)
    return stage, real_after


@pytest.fixture(autouse=True)
def _context():
    tc.clear_seeds()
    token = current_thread_id.set(NAMESPACE)
    yield
    current_thread_id.reset(token)
    tc.clear_seeds()


def test_calibrated_splice_below_the_hard_line_is_handled() -> None:
    stage, real_after = asyncio.run(_splice_after_hard_line(_calibrated_state()))
    assert real_after < HARD
    assert stage.handled, "真实用量已在硬线之下，不应再强制同步压缩"
    assert stage.tokens is not None and abs(stage.tokens - real_after) <= real_after * 0.03
    assert stage.payload[COMPACT_PAYLOAD_TOKENS_AFTER] == stage.tokens
    assert stage.messages[0].content.startswith(SUMMARY_HANDOFF_PREFIX)


def test_finalize_usage_records_the_main_request_sample_and_seed() -> None:
    """主请求回复后由 ``_finalize_agent_usage`` 采样并写种子；它是唯一的采样入口（摘要请求不经过这里）。"""
    from app.agent.nodes.agent_node_usage import _finalize_agent_usage

    class _ProfileEngine:
        async def get_model_profile(self, _model_id):
            return {"context_window": WINDOW}

    history = _history(2)
    previous_index = 3
    response = _iteration(3)[0]
    state = {
        **_calibrated_state(),
        "last_api_usage": {"input_tokens": FIXED + _real_tokens(history[:previous_index])},
        "last_usage_message_index": previous_index,
    }
    update = {"last_api_usage": {"input_tokens": FIXED + _real_tokens(history)}, "last_usage_message_index": 5}
    subagent = {"instance_thread_id": "", "worker_id": ""}
    asyncio.run(
        _finalize_agent_usage(
            update=update,
            state=state,
            current_messages=history,
            response=response,
            engine=_ProfileEngine(),
            model_id=MODEL,
            compacted=False,
            effective_thread_id=NAMESPACE,
            subagent=subagent,
            config=None,
        )
    )
    record = update[TOKEN_ESTIMATE_STATE_KEY]
    assert record[tc.CALIBRATION_SAMPLES] == state[TOKEN_ESTIMATE_STATE_KEY][tc.CALIBRATION_SAMPLES] + 1
    assert tc.calibration_seed(NAMESPACE, MODEL) == record


def test_subagent_instance_memory_persists_the_calibration() -> None:
    from app.agent.subagent_store import decode_checkpoint, encode_checkpoint

    state = {**_calibrated_state(), "messages": []}
    assert decode_checkpoint(encode_checkpoint(state))[TOKEN_ESTIMATE_STATE_KEY] == state[TOKEN_ESTIMATE_STATE_KEY]


def test_uncalibrated_splice_reproduces_the_false_hard_line() -> None:
    """对照组：没有校准样本（旧行为）时虚高的 after 越过硬线，换入被判未处理——即本次修复的问题。"""
    stage, real_after = asyncio.run(_splice_after_hard_line({"surface": "local"}))
    assert real_after < HARD
    assert stage.tokens is not None and stage.tokens >= HARD
    assert not stage.handled
