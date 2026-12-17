"""用户主动压缩走后台任务（设计 §4.4「手动压缩」）：启动即结束本轮、轮后经 worker 通道送达；
选不出切点、不适用或启动出错时回退同步；上一轮移交的任务未送达时手动与自动都不重复启动。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent.context import background_compact as bc
from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_COMPACTION_ID,
    COMPACT_PAYLOAD_CUT_ANCHOR,
    CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
)
from app.agent.context.compact import SUMMARY_HANDOFF_PREFIX, build_spliced_messages
from app.agent.context.compact_result import COMPACT_PAYLOAD_SUMMARY_TEXT
from app.agent.context.config import AUTOCOMPACT_TRIGGER_RATIO, COMPACT_RETAINED_TAIL_RATIO
from app.agent.context.tokens import estimate_messages_tokens
from app.agent.nodes import agent_node_background_compact as stage_mod
from app.agent.nodes import agent_node_support as support
from app.agent.nodes.test_agent_node_background_compact import (
    _LLM,
    BAND_TOKENS,
    MODEL,
    SUMMARY,
    WINDOW,
    _Engine,
    _history,
)
from app.api.agent.compact_stream import turn_end_frames
from app.primitives.messages import AIMessage, HumanMessage
from app.runtime.context import current_stream_id, current_thread_id
from app.tools import delegate_background as bg

NS = "thread-manual"
OWNER = "stream-manual"
ANCHOR = {"seq": 3}
MANUAL_TOKENS = 1_000
# 15% 尾部预算装得下整段 _history() 的窗口（手动轮没有真实 usage，按字符估算偏小）。
LARGE_WINDOW = 1_000_000
SUMMARY_TEXT_MARK = "User Goal: ship it"


@pytest.fixture(autouse=True)
def _context(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    bg.reset_for_tests()
    monkeypatch.setattr(bc, "post_compact_attachments", lambda _state, _registry: [])
    thread_token = current_thread_id.set(NS)
    stream_token = current_stream_id.set(OWNER)
    yield
    current_stream_id.reset(stream_token)
    current_thread_id.reset(thread_token)
    bc.background_compact_registry.cancel(NS)
    bg.reset_for_tests()


class _Recorder:
    """像流一样把启动帧的切点确认成前端锚点。"""

    def __init__(self, registry: bc.BackgroundCompactRegistry) -> None:
        self.registry = registry
        self.events: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, name: str, payload: dict[str, Any], _config) -> None:
        self.events.append((name, payload))
        if name == CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED:
            self.registry.confirm_anchor(NS, payload[COMPACT_PAYLOAD_COMPACTION_ID], ANCHOR)


async def _manual(registry, messages, *, engine, recorder, state=None, window: int = WINDOW) -> bool:
    return await stage_mod.manual_background_compact(
        messages,
        state if state is not None else {"surface": "local"},
        engine,
        None,
        None,
        None,
        model_id=MODEL,
        context_window=window,
        tokens=MANUAL_TOKENS,
        hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
        emit=recorder,
        registry=registry,
    )


async def _band_stage(registry, messages, *, engine, recorder):
    return await stage_mod.background_compact_stage(
        messages,
        {"surface": "local"},
        engine,
        None,
        None,
        None,
        model_id=MODEL,
        context_window=WINDOW,
        tokens=BAND_TOKENS,
        hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
        emit=recorder,
        registry=registry,
    )


async def _settle_tasks() -> None:
    for _ in range(3):
        await asyncio.sleep(0)


def test_manual_starts_a_job_below_the_soft_line_without_waiting() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        recorder, gate = _Recorder(registry), asyncio.Event()
        assert await _manual(registry, _history(), engine=_Engine(_LLM(gate)), recorder=recorder)
        job = registry.get(NS)
        assert job is not None and not job.task.done()
        assert [name for name, _ in recorder.events] == [CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED]
        gate.set()
        await asyncio.wait({job.task}, timeout=1)

    asyncio.run(_scenario())


def test_maybe_compact_manual_returns_uncompacted_and_skips_sync_compaction() -> None:
    async def _scenario() -> None:
        llm, messages = _LLM(asyncio.Event()), _history()
        engine = _Engine(llm)
        engine.get_model_profile = AsyncMock(return_value={"context_window": WINDOW})
        state = {"surface": "local", "manual_compact": True, "model_config": {"agent": MODEL}}
        with patch.object(support, "compact_conversation", new=AsyncMock()) as sync_compact:
            result = await support._maybe_compact(messages, state, engine, None)
        assert result == (messages, False, False, 0, False, None)
        sync_compact.assert_not_awaited()
        job = bc.background_compact_registry.get(NS)
        assert job is not None and not job.task.done()
        llm.gate.set()
        await asyncio.wait({job.task}, timeout=1)

    asyncio.run(_scenario())


def test_manual_falls_back_to_sync_when_no_cut_fits() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        recorder = _Recorder(registry)
        # 没有带锚点的模型消息：前端无从定位切点。
        short = [HumanMessage(content="hi", id="seg:1"), AIMessage(content="hello")]
        assert not await _manual(registry, short, engine=_Engine(_LLM()), recorder=recorder)
        assert registry.get(NS) is None and recorder.events == []

    asyncio.run(_scenario())


def test_manual_falls_back_to_sync_on_remote_surface() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        recorder = _Recorder(registry)
        state = {"surface": "remote"}
        assert not await _manual(registry, _history(), engine=_Engine(_LLM()), recorder=recorder, state=state)
        assert registry.get(NS) is None and recorder.events == []

    asyncio.run(_scenario())


def test_manual_falls_back_to_sync_when_start_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stage_mod, "_start", AsyncMock(side_effect=RuntimeError("boom")))

    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        assert not await _manual(registry, _history(), engine=_Engine(_LLM()), recorder=_Recorder(registry))

    asyncio.run(_scenario())


def test_manual_job_is_handed_off_at_turn_end_and_claimable_after_it_finishes() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        recorder, gate = _Recorder(registry), asyncio.Event()
        assert await _manual(registry, _history(), engine=_Engine(_LLM(gate)), recorder=recorder)
        job = registry.get(NS)
        # 手动压缩这一轮立即结束：流结束把任务移交 worker 通道，而不是作废。
        assert turn_end_frames(NS, OWNER, registry) == []
        assert registry.get(NS) is None and stage_mod.post_turn_pending(NS)

        gate.set()
        await _settle_tasks()
        assert job.task.done()
        claim_id, results = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        payload = results[0]["payload"]
        assert "User Goal: ship it" in payload[COMPACT_PAYLOAD_SUMMARY_TEXT]
        assert payload[COMPACT_PAYLOAD_COMPACTION_ID] == job.snapshot.compaction_id
        assert payload[COMPACT_PAYLOAD_CUT_ANCHOR] == ANCHOR
        # 认领后未结算仍算待送达；结算后才放行新任务。
        assert stage_mod.post_turn_pending(NS)
        assert bg.settle_claim(NS, claim_id, delivered=True) == 1
        assert not stage_mod.post_turn_pending(NS)

    asyncio.run(_scenario())


def test_manual_summary_covers_most_history_even_when_the_ratio_tail_fits_it_all() -> None:
    """V7-4：手动轮按字符估算的历史远小于 15% 窗口，旧逻辑切在第 1 条、换入后消息数不降。"""

    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        recorder, messages = _Recorder(registry), _history()
        assert estimate_messages_tokens(messages) <= int(LARGE_WINDOW * COMPACT_RETAINED_TAIL_RATIO)
        assert await _manual(registry, messages, engine=_Engine(_LLM()), recorder=recorder, window=LARGE_WINDOW)
        job = registry.get(NS)
        assert job is not None
        turn_end_frames(NS, OWNER, registry)
        await _settle_tasks()
        claim_id, results = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        assert results and claim_id
        cut = job.snapshot.cut
        assert cut > len(messages) // 2
        # 移交后的任务结果留在 task 上（登记表不再结算它）。
        result = job.task.result()
        assert result.messages_compacted == cut
        tail = messages[cut:]
        spliced = build_spliced_messages(result, tail)
        assert len(spliced) < len(messages)
        # 无重复无丢失：摘要覆盖 messages[:cut]，其后逐条原样保留。
        assert spliced[0].content.startswith(SUMMARY_HANDOFF_PREFIX) and SUMMARY_TEXT_MARK in spliced[0].content
        assert spliced[1:] == tail and messages[:cut] + tail == messages

    asyncio.run(_scenario())


def test_pending_handoff_blocks_new_manual_and_band_jobs() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        recorder, gate = _Recorder(registry), asyncio.Event()
        messages = _history()
        assert await _manual(registry, messages, engine=_Engine(_LLM(gate)), recorder=recorder)
        handed = registry.get(NS)
        turn_end_frames(NS, OWNER, registry)

        # 再点「压缩」：不重复启动，本轮照样立即结束。
        assert await _manual(registry, messages, engine=_Engine(_LLM()), recorder=recorder)
        # 自动压缩在 band 内也不启动：新任务会覆盖前端暂存，让快做完的那份白做。
        stage = await _band_stage(registry, messages, engine=_Engine(_LLM()), recorder=recorder)
        assert stage.handled and not stage.spliced
        assert registry.get(NS) is None
        assert len(recorder.events) == 1

        gate.set()
        await asyncio.wait({handed.task}, timeout=1)
        await _settle_tasks()
        claim_id, _ = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        bg.settle_claim(NS, claim_id, delivered=True)
        await _band_stage(registry, messages, engine=_Engine(_LLM()), recorder=recorder)
        assert registry.get(NS) is not None
        await asyncio.wait({registry.get(NS).task}, timeout=1)

    asyncio.run(_scenario())


def test_has_open_kind_tracks_undelivered_jobs_of_that_kind_only() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        assert not bg.has_open_kind(NS, bg.KIND_COMPACTION)
        gate = asyncio.Event()
        await _manual(registry, _history(), engine=_Engine(_LLM(gate)), recorder=_Recorder(registry))
        job = registry.get(NS)
        turn_end_frames(NS, OWNER, registry)
        assert bg.has_open_kind(NS, bg.KIND_COMPACTION)
        assert not bg.has_open_kind(NS, bg.KIND_SUBAGENT)
        assert not bg.has_open_kind("other-thread", bg.KIND_COMPACTION)
        gate.set()
        await asyncio.wait({job.task}, timeout=1)

    asyncio.run(_scenario())
