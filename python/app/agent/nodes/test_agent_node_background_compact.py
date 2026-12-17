"""agent 节点入口的后台压缩阶段：启动不等待、就绪换入、校验失败丢弃、硬线等待后回退、headless 走同步。"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.agent.context import background_compact as bg
from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_COMPACTION_ID,
    COMPACT_PAYLOAD_CUT_MESSAGE_ID,
    COMPACT_PAYLOAD_MESSAGES_RETAINED,
    CUSTOM_EVENT_COMPACT_APPLIED,
    CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
    CUSTOM_EVENT_COMPACT_DISCARDED,
    HOST_BACKGROUND_WAKE_STATE_KEY,
    UNATTENDED_STATE_KEY,
)
from app.agent.context.compact import (
    COMPACT_PAYLOAD_TOKENS_AFTER,
    COMPACT_PAYLOAD_TOKENS_BEFORE,
    CUSTOM_EVENT_COMPACT_DONE,
    SUMMARY_HANDOFF_PREFIX,
)
from app.agent.context.config import AUTOCOMPACT_TRIGGER_RATIO, BACKGROUND_COMPACT_SOFT_RATIO
from app.agent.context.tokens import estimate_messages_tokens
from app.agent.nodes import agent_node_background_compact as stage_mod
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from app.runtime.context import current_stream_id, current_thread_id

MODEL = "model-a"
WINDOW = 200_000
ITERATION_CHARS = 30_000
SUMMARY = "<handoff_state>\n1. User Goal: ship it\n</handoff_state>"
BAND_TOKENS = int(WINDOW * (BACKGROUND_COMPACT_SOFT_RATIO + AUTOCOMPACT_TRIGGER_RATIO) / 2)
HARD_TOKENS = int(WINDOW * AUTOCOMPACT_TRIGGER_RATIO)


def _iteration(n: int) -> list[BaseMessage]:
    return [
        AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {}, "id": f"call-{n}"}]),
        ToolMessage(content=f"result-{n} " + "x" * ITERATION_CHARS, tool_call_id=f"call-{n}"),
    ]


def _history(iterations: int = 6) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in range(1, iterations + 1):
        messages += _iteration(n)
    return messages


class _LLM:
    def __init__(self, gate: asyncio.Event | None = None) -> None:
        self.gate = gate
        self.calls = 0

    async def ainvoke(self, _messages, config=None):
        self.calls += 1
        if self.gate is not None:
            await self.gate.wait()
        return AIMessage(content=SUMMARY)


class _Engine:
    def __init__(self, llm: _LLM) -> None:
        self.llm = llm

    async def get_model(self, _model_id):
        return self.llm


class _Recorder:
    """记下节点发出的事件；给了 registry 时像流一样确认启动帧的切点锚点。"""

    def __init__(self, registry: bg.BackgroundCompactRegistry | None = None) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []
        self.registry = registry

    async def __call__(self, name: str, payload: dict[str, Any], _config) -> None:
        self.events.append((name, payload))
        if self.registry is not None and name == CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED:
            self.registry.confirm_anchor("thread-bg", payload[COMPACT_PAYLOAD_COMPACTION_ID])

    def names(self) -> list[str]:
        return [name for name, _ in self.events]


async def _stage(registry, messages, *, tokens, engine, recorder, state=None, model_id=MODEL):
    return await stage_mod.background_compact_stage(
        messages,
        state if state is not None else {"surface": "local"},
        engine,
        None,
        None,
        None,
        model_id=model_id,
        context_window=WINDOW,
        tokens=tokens,
        hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
        emit=recorder,
        registry=registry,
    )


@pytest.fixture(autouse=True)
def _thread_id():
    token = current_thread_id.set("thread-bg")
    yield
    current_thread_id.reset(token)


def test_below_soft_line_does_nothing() -> None:
    async def _scenario() -> None:
        registry, recorder = bg.BackgroundCompactRegistry(), _Recorder()
        result = await _stage(registry, _history(), tokens=1_000, engine=_Engine(_LLM()), recorder=recorder)
        assert result.handled and not result.spliced
        assert registry.get("thread-bg") is None
        assert recorder.events == []

    asyncio.run(_scenario())


def test_band_starts_a_job_without_waiting_for_it() -> None:
    async def _scenario() -> None:
        registry, recorder = bg.BackgroundCompactRegistry(), _Recorder()
        gate = asyncio.Event()
        messages = _history()
        result = await _stage(registry, messages, tokens=BAND_TOKENS, engine=_Engine(_LLM(gate)), recorder=recorder)
        assert result.handled and result.messages == messages
        job = registry.get("thread-bg")
        assert job is not None and not job.task.done()
        name, payload = recorder.events[0]
        assert name == CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED
        assert payload[COMPACT_PAYLOAD_COMPACTION_ID] == job.snapshot.compaction_id
        assert payload[COMPACT_PAYLOAD_CUT_MESSAGE_ID] == messages[job.snapshot.cut].id
        gate.set()
        await asyncio.wait({job.task}, timeout=1)

    asyncio.run(_scenario())


def test_ready_job_is_spliced_at_the_next_node_entry() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        recorder = _Recorder(registry)
        messages = _history()
        await _stage(registry, messages, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
        job = registry.get("thread-bg")
        await asyncio.wait({job.task}, timeout=1)
        grown = [*messages, *_iteration(7)]
        result = await _stage(registry, grown, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
        assert result.handled and result.spliced
        # 方案甲：换入后首条即摘要，不带分界标记；无技能时没有附件，紧接原样保留的尾部。
        assert result.messages[0].content.startswith(SUMMARY_HANDOFF_PREFIX)
        assert result.messages[1:] == grown[job.snapshot.cut :]
        assert result.payload[COMPACT_PAYLOAD_COMPACTION_ID] == job.snapshot.compaction_id
        assert result.payload[COMPACT_PAYLOAD_MESSAGES_RETAINED] == len(grown) - job.snapshot.cut
        assert stage_mod.compact_event_name(result.payload) == CUSTOM_EVENT_COMPACT_APPLIED
        assert stage_mod.compact_event_name({}) == CUSTOM_EVENT_COMPACT_DONE

    asyncio.run(_scenario())


def test_invalid_ready_job_is_discarded_and_history_is_untouched() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        recorder = _Recorder(registry)
        messages = _history()
        await _stage(registry, messages, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
        await asyncio.wait({registry.get("thread-bg").task}, timeout=1)
        result = await _stage(
            registry, messages, tokens=1_000, engine=_Engine(_LLM()), recorder=recorder, model_id="model-b"
        )
        assert result.handled and not result.spliced and result.messages == messages
        name, payload = recorder.events[-1]
        assert name == CUSTOM_EVENT_COMPACT_DISCARDED
        assert payload["reason"] == "model_changed"

    asyncio.run(_scenario())


def test_hard_line_waits_then_cancels_and_falls_back_to_sync(monkeypatch) -> None:
    monkeypatch.setattr(stage_mod, "BACKGROUND_COMPACT_HARD_WAIT_SECONDS", 0.01)

    async def _scenario() -> None:
        registry, recorder = bg.BackgroundCompactRegistry(), _Recorder()
        engine = _Engine(_LLM(asyncio.Event()))
        messages = _history()
        await _stage(registry, messages, tokens=BAND_TOKENS, engine=engine, recorder=recorder)
        job = registry.get("thread-bg")
        result = await _stage(registry, messages, tokens=HARD_TOKENS, engine=engine, recorder=recorder)
        assert not result.handled and not result.spliced
        assert registry.get("thread-bg") is None
        await asyncio.sleep(0)
        assert job.task.cancelled()
        assert recorder.names()[-1] == CUSTOM_EVENT_COMPACT_DISCARDED

    asyncio.run(_scenario())


def test_splice_still_over_the_hard_line_hands_back_to_sync_without_error() -> None:
    """换入后的整段上下文（固定开销 + 摘要 + 尾部）仍在硬线之上：已换入，但交回同步路径再压一次。

    固定开销按节点入口用量减消息估算：用量大到连换入后的历史都放不下时，``handled`` 为假。
    """

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        recorder = _Recorder(registry)
        messages = _history()
        await _stage(registry, messages, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
        await asyncio.wait({registry.get("thread-bg").task}, timeout=1)
        # 固定开销本身就到了硬线：再怎么切尾部，换入后也放不下。
        tokens = HARD_TOKENS + estimate_messages_tokens(messages)
        result = await _stage(registry, messages, tokens=tokens, engine=_Engine(_LLM()), recorder=recorder)
        assert result.spliced and not result.handled
        assert result.payload is not None and result.tokens is not None
        assert result.tokens >= HARD_TOKENS
        assert result.payload[COMPACT_PAYLOAD_TOKENS_AFTER] == result.tokens
        assert result.payload[COMPACT_PAYLOAD_TOKENS_BEFORE] == tokens

    asyncio.run(_scenario())


def test_unconfirmed_anchor_is_never_spliced() -> None:
    """流没把切点翻成前端锚点（前端未登记暂存）：结果就绪也不换入，两端历史不分叉。"""

    async def _scenario() -> None:
        registry, recorder = bg.BackgroundCompactRegistry(), _Recorder()
        messages = _history()
        token = current_stream_id.set("stream-1")
        try:
            await _stage(registry, messages, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
        finally:
            current_stream_id.reset(token)
        job = registry.get("thread-bg")
        assert job.owner == "stream-1" and not job.anchor_confirmed
        await asyncio.wait({job.task}, timeout=1)
        grown = [*messages, *_iteration(7)]
        result = await _stage(registry, grown, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
        assert not result.spliced and result.messages == grown
        assert recorder.names() == [CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED]

    asyncio.run(_scenario())


def test_remote_surface_hands_back_to_sync_compaction() -> None:
    async def _scenario() -> None:
        registry, recorder = bg.BackgroundCompactRegistry(), _Recorder()
        result = await _stage(
            registry,
            _history(),
            tokens=BAND_TOKENS,
            engine=_Engine(_LLM()),
            recorder=recorder,
            state={"surface": "remote"},
        )
        assert not result.handled
        assert registry.get("thread-bg") is None and recorder.events == []

    asyncio.run(_scenario())


@pytest.mark.parametrize("flag", [UNATTENDED_STATE_KEY, HOST_BACKGROUND_WAKE_STATE_KEY])
def test_unattended_turns_hand_back_to_sync_compaction(flag) -> None:
    async def _scenario() -> None:
        registry, recorder = bg.BackgroundCompactRegistry(), _Recorder()
        result = await _stage(
            registry,
            _history(),
            tokens=BAND_TOKENS,
            engine=_Engine(_LLM()),
            recorder=recorder,
            state={"surface": "local", flag: True},
        )
        assert not result.handled
        assert registry.get("thread-bg") is None and recorder.events == []

    asyncio.run(_scenario())


def test_hard_line_cancels_a_doomed_job_without_waiting(monkeypatch) -> None:
    """S4：模型已换，在途结果注定丢弃：不等满硬线超时，立即取消走同步。"""
    monkeypatch.setattr(stage_mod, "BACKGROUND_COMPACT_HARD_WAIT_SECONDS", 60)

    async def _scenario() -> None:
        registry, recorder = bg.BackgroundCompactRegistry(), _Recorder()
        engine = _Engine(_LLM(asyncio.Event()))
        messages = _history()
        await _stage(registry, messages, tokens=BAND_TOKENS, engine=engine, recorder=recorder)
        job = registry.get("thread-bg")
        result = await asyncio.wait_for(
            _stage(registry, messages, tokens=HARD_TOKENS, engine=engine, recorder=recorder, model_id="model-b"),
            timeout=5,
        )
        assert not result.handled and registry.get("thread-bg") is None
        await asyncio.sleep(0)
        assert job.task.cancelled()
        name, payload = recorder.events[-1]
        assert name == CUSTOM_EVENT_COMPACT_DISCARDED and payload["reason"] == "model_changed"

    asyncio.run(_scenario())


def test_same_turn_restarts_only_after_new_messages_and_never_overlaps() -> None:
    """V7-2 (c)：同一条流换入后用量仍在软硬线之间，可再整理一次，但要防抖。

    换入的那次入口不启动；历史没有新增时不启动；有新增后才启动第二个任务；
    第二个任务在途期间再来的入口不重复启动（同一时刻至多一个）。
    """

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        recorder = _Recorder(registry)
        messages = _history()

        def started() -> int:
            return recorder.names().count(CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED)

        token = current_stream_id.set("stream-1")
        try:
            await _stage(registry, messages, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
            await asyncio.wait({registry.get("thread-bg").task}, timeout=1)
            result = await _stage(registry, messages, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
            assert result.spliced and registry.get("thread-bg") is None and started() == 1

            same = await _stage(
                registry, result.messages, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder
            )
            assert same.handled and not same.spliced and registry.get("thread-bg") is None and started() == 1

            gate = asyncio.Event()
            grown = [*result.messages, *_iteration(8)]
            await _stage(registry, grown, tokens=BAND_TOKENS, engine=_Engine(_LLM(gate)), recorder=recorder)
            second = registry.get("thread-bg")
            assert second is not None and not second.task.done() and started() == 2
            assert second.snapshot.message_count == len(grown)

            more = [*grown, *_iteration(9)]
            await _stage(registry, more, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
            assert registry.get("thread-bg") is second and started() == 2
            gate.set()
            await asyncio.wait({second.task}, timeout=1)
        finally:
            current_stream_id.reset(token)

    asyncio.run(_scenario())


def test_user_cancel_still_blocks_restarts_for_the_rest_of_the_turn() -> None:
    """用户取消后的抑制独立于换入防抖：即使历史继续增长，本条流也不再自动启动。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        recorder = _Recorder(registry)
        messages = _history()
        token = current_stream_id.set("stream-1")
        try:
            await _stage(
                registry, messages, tokens=BAND_TOKENS, engine=_Engine(_LLM(asyncio.Event())), recorder=recorder
            )
            job = registry.get("thread-bg")
            assert registry.cancel_by_user("thread-bg", job.snapshot.compaction_id)
            grown = [*messages, *_iteration(7)]
            await _stage(registry, grown, tokens=BAND_TOKENS, engine=_Engine(_LLM()), recorder=recorder)
        finally:
            current_stream_id.reset(token)
        assert registry.get("thread-bg") is None
        assert recorder.names().count(CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED) == 1

    asyncio.run(_scenario())
