"""V7-1：85% 处的压缩命中主前缀缓存（非阻断式上下文压缩设计 §4.4「硬线处的切点整理」）。

场景取 10-30 联调：qwen 80k 窗口、system + 工具约 38.5k、单轮分段读大文件（每段约 4k token）。节点入口用量用
实测量级的字面量，不由消息估算反推；切点、截断与拼接都走真实实现，只替换 LLM。
"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest

from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_COMPACTION_ID,
    COMPACT_PAYLOAD_CUT_MESSAGE_ID,
    CUSTOM_EVENT_COMPACT_APPLIED,
)
from app.agent.context.cache_boundary import build_cache_snapshot, cache_namespace_fingerprint
from app.agent.context.cache_boundary import instruction_snapshot_fingerprint as _instruction_fp
from app.agent.context.cache_metadata import fingerprint
from app.agent.context.compact import COMPACT_PAYLOAD_TOKENS_AFTER, CUSTOM_EVENT_COMPACT_STARTED, SUMMARY_HANDOFF_PREFIX
from app.agent.context.compact_main_prefix import MAIN_PREFIX_PREAMBLE, MainPrefixRequest, fits_main_prefix
from app.agent.context.compact_registry import BackgroundCompactRegistry
from app.agent.context.compact_summary_budget import (
    COMPACT_SUMMARY_UPDATE_HEADER,
    COMPACT_SUMMARY_UPDATE_SEPARATOR,
    HANDOFF_UPDATE_TAG,
)
from app.agent.context.config import AUTOCOMPACT_TRIGGER_RATIO
from app.agent.context.prompt import CUT_NOTE_PREFIX_ONLY
from app.agent.context.tool_turns import validate_pairing
from app.agent.nodes import agent_node_background_compact as stage_mod
from app.agent.nodes import agent_node_support as support_module
from app.llm.proxy.context import REQUEST_PURPOSE_COMPACTION_SUMMARY, current_conversation_id, wire_cache_affinity
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage
from app.runtime.context import current_stream_id, current_thread_id

NS = "thread-v7"
STREAM = "stream-v7"
MODEL = "qwen"
WINDOW = 80_000
#: 联调里 85% 触发同步压缩时的节点入口用量（≥ 硬线 68k）。
HARD_USAGE = 68_500
#: 每段约 4k token（按 3 字符 / token）。
PIECE_CHARS = 12_000
PIECES = 7
AFFINITY_EPOCH = 3
SUMMARY = "<handoff_state>\n1. User Goal: 读完大文件\n</handoff_state>"


def _piece(n: int, size: int = PIECE_CHARS) -> list[BaseMessage]:
    return [
        AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "read", "args": {"part": n}, "id": f"call-{n}"}]),
        ToolMessage(content=f"part-{n} " + "x" * size, tool_call_id=f"call-{n}", id=f"tool-{n}"),
    ]


def _history(pieces: int = PIECES, last_size: int = PIECE_CHARS) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="分段读完 big.log", id="seg:1")]
    for n in range(1, pieces):
        messages += _piece(n)
    return messages + _piece(pieces, last_size)


class _LLM:
    """记下每次请求发出的消息、cache affinity 与 DAB 守卫 namespace。"""

    def __init__(self, reply: AIMessage | Exception) -> None:
        self.reply = reply
        self.calls: list[dict[str, Any]] = []

    async def ainvoke(self, messages, config=None):
        self.calls.append(
            {"messages": list(messages), "affinity": wire_cache_affinity(), "namespace": current_conversation_id.get()}
        )
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


class _Engine:
    def __init__(self, llm: _LLM) -> None:
        self.llm = llm

    async def get_model(self, _model_id):
        return self.llm

    async def get_model_profile(self, _model_id):
        return {"context_window": WINDOW}


class _Recorder:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []

    async def __call__(self, name: str, payload: dict[str, Any], _config) -> None:
        self.events.append((name, payload))

    def names(self) -> list[str]:
        return [name for name, _ in self.events]


def _prefix_factory(llm: _LLM, wire: list[BaseMessage]):
    async def _factory() -> MainPrefixRequest:
        return MainPrefixRequest(
            llm=llm,
            system_content="MAIN SYSTEM",
            wire_history=list(wire),
            affinity_conversation_id=NS,
            affinity_epoch=AFFINITY_EPOCH,
        )

    return _factory


@pytest.fixture(autouse=True)
def _context(monkeypatch: pytest.MonkeyPatch):
    thread = current_thread_id.set(NS)
    stream = current_stream_id.set(STREAM)
    monkeypatch.setattr("app.agent.context.background_compact.post_compact_attachments", lambda _s, _r: [])
    yield
    current_stream_id.reset(stream)
    current_thread_id.reset(thread)


async def _stage(registry, messages, main_llm, standalone, recorder, *, wire=None, tokens=HARD_USAGE):
    return await stage_mod.background_compact_stage(
        messages,
        {"surface": "local"},
        _Engine(standalone),
        None,
        None,
        _prefix_factory(main_llm, messages if wire is None else wire),
        model_id=MODEL,
        context_window=WINDOW,
        tokens=tokens,
        hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
        emit=recorder,
        registry=registry,
    )


def test_hard_line_compaction_sends_only_the_prefix_before_the_cut_with_affinity() -> None:
    async def _scenario() -> None:
        # 旧口径：整段 68.5k + 16k 余量放不下 80k，只能退回不带 affinity 的独立请求。
        assert not fits_main_prefix(HARD_USAGE, WINDOW)
        registry, recorder = BackgroundCompactRegistry(), _Recorder()
        messages = _history()
        main_llm, standalone = _LLM(AIMessage(content=SUMMARY)), _LLM(AIMessage(content="unused"))
        stage = await _stage(registry, messages, main_llm, standalone, recorder)

        assert standalone.calls == [] and len(main_llm.calls) == 1
        call = main_llm.calls[0]
        cut = messages.index(next(m for m in messages if m.id == stage.payload[COMPACT_PAYLOAD_CUT_MESSAGE_ID]))
        sent = call["messages"]
        assert sent[0] == SystemMessage(content="MAIN SYSTEM")
        assert sent[1:-1] == messages[:cut]
        assert validate_pairing(sent[1:-1]).ok
        assert sent[-1].content.startswith(MAIN_PREFIX_PREAMBLE) and CUT_NOTE_PREFIX_ONLY in sent[-1].content
        assert call["affinity"] == {"conversation_id": NS, "cache_epoch": AFFINITY_EPOCH}
        # 守卫 namespace 按实际发出的消息（截断后的前缀 + 指令）算。
        snapshot = build_cache_snapshot(
            system_content="MAIN SYSTEM",
            tools=[],
            messages=sent[1:],
            model_key=MODEL,
            request_options={},
            scope_fingerprint=fingerprint({"role": REQUEST_PURPOSE_COMPACTION_SUMMARY}),
            instruction_fingerprint=_instruction_fp(),
            mode_signature=REQUEST_PURPOSE_COMPACTION_SUMMARY,
        )
        assert call["namespace"].endswith(cache_namespace_fingerprint(snapshot)[7:])

        # 按换入形态拼回：摘要 + 原样保留的尾部；整段落在硬线以下，本节点不再同步压缩。
        assert stage.spliced and stage.handled
        assert stage.messages[0].content.startswith(SUMMARY_HANDOFF_PREFIX)
        assert stage.messages[1:] == messages[cut:]
        assert stage.tokens == stage.payload[COMPACT_PAYLOAD_TOKENS_AFTER] < int(WINDOW * AUTOCOMPACT_TRIGGER_RATIO)
        assert stage_mod.compact_event_name(stage.payload) == CUSTOM_EVENT_COMPACT_APPLIED
        assert stage.payload[COMPACT_PAYLOAD_COMPACTION_ID]
        assert recorder.names() == [CUSTOM_EVENT_COMPACT_STARTED]

    asyncio.run(_scenario())


def test_tail_too_large_to_land_below_the_hard_line_falls_back_without_a_request() -> None:
    """最后一次迭代本身约 20k：保留它换入后仍在硬线之上，不做切点整理、不发帧，交回整段同步压缩。"""

    async def _scenario() -> None:
        registry, recorder = BackgroundCompactRegistry(), _Recorder()
        messages = _history(PIECES - 3, last_size=PIECE_CHARS * 5)
        main_llm, standalone = _LLM(AIMessage(content=SUMMARY)), _LLM(AIMessage(content="unused"))
        stage = await _stage(registry, messages, main_llm, standalone, recorder)
        assert not stage.handled and not stage.spliced and stage.messages == messages
        assert main_llm.calls == [] and standalone.calls == [] and recorder.events == []

    asyncio.run(_scenario())


def test_cut_missing_from_the_wire_falls_back_without_a_request() -> None:
    """wire 里找不到切点（截不出前缀就命不中缓存）：不做切点整理。"""

    async def _scenario() -> None:
        registry, recorder = BackgroundCompactRegistry(), _Recorder()
        messages = _history()
        wire = [message.model_copy(update={"id": None}) for message in messages]
        main_llm, standalone = _LLM(AIMessage(content=SUMMARY)), _LLM(AIMessage(content="unused"))
        stage = await _stage(registry, messages, main_llm, standalone, recorder, wire=wire)
        assert not stage.handled and main_llm.calls == [] and recorder.events == []

    asyncio.run(_scenario())


@pytest.mark.asyncio
async def test_failed_cut_compaction_falls_back_to_whole_sync_compaction(monkeypatch) -> None:
    """主前缀与独立请求都失败：不报错、不计失败，``_maybe_compact`` 在原历史上走整段同步压缩。"""
    messages = _history()
    main_llm, standalone = _LLM(ValueError("bad request")), _LLM(ValueError("bad request"))
    recorder = _Recorder()
    synced: list[list[BaseMessage]] = []

    async def _sync(history, *_args, **_kwargs):
        synced.append(history)
        from app.agent.context.compact import CompactResult

        return CompactResult(summary_msg=HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "s"), summary_text="s")

    monkeypatch.setattr(support_module, "compact_conversation", _sync)
    monkeypatch.setattr(support_module, "_emit_compact_event", recorder)
    state = {
        "surface": "local",
        "model_config": {"agent": MODEL},
        "last_api_usage": {"input_tokens": HARD_USAGE, "output_tokens": 0},
        "last_usage_message_index": len(messages) - 1,
    }
    try:
        result = await support_module._maybe_compact(
            messages, state, _Engine(standalone), None, main_prefix=_prefix_factory(main_llm, messages)
        )
    finally:
        stage_mod.background_compact_registry.end_turn(NS, STREAM)
    assert len(main_llm.calls) == 1 and len(standalone.calls) == 1
    assert synced == [messages]
    _, compacted, succeeded, failures, _, payload = result
    assert compacted and succeeded and failures == 0
    assert payload is not None and COMPACT_PAYLOAD_COMPACTION_ID not in payload
    # 切点整理的进行中卡片与同步压缩的是同一张（前端按 turn 去重），最终由 compact_done 收尾。
    assert recorder.names().count(CUSTOM_EVENT_COMPACT_STARTED) == 2


PRIOR = "Handoff State:\n1. User Goal: 读完 big.log\n8. Remaining Steps: 读第 2 段"
UPDATE = "2. Current Task State: 读到第 5 段\n9. Exact Latest User Intent: 继续读"


def _history_after_summary() -> list[BaseMessage]:
    return [HumanMessage(content=SUMMARY_HANDOFF_PREFIX + PRIOR, id="seg:1"), *_history()[1:]]


def test_hard_line_cut_compaction_appends_an_update_to_the_prior_summary() -> None:
    """0.4.5 §2.十八：切点前的历史以旧摘要开头时，硬线切点整理也只写更新段，旧摘要原文保留。"""

    async def _scenario() -> None:
        registry, recorder = BackgroundCompactRegistry(), _Recorder()
        messages = _history_after_summary()
        reply = AIMessage(content=f"<{HANDOFF_UPDATE_TAG}>{UPDATE}</{HANDOFF_UPDATE_TAG}>")
        main_llm, standalone = _LLM(reply), _LLM(AIMessage(content="unused"))
        stage = await _stage(registry, messages, main_llm, standalone, recorder)
        assert stage.spliced and stage.handled and standalone.calls == []
        assert f"<{HANDOFF_UPDATE_TAG}>" in main_llm.calls[0]["messages"][-1].content
        expected = PRIOR + COMPACT_SUMMARY_UPDATE_SEPARATOR + COMPACT_SUMMARY_UPDATE_HEADER + UPDATE
        assert stage.messages[0].content == SUMMARY_HANDOFF_PREFIX + expected

    asyncio.run(_scenario())


def test_empty_hard_line_update_falls_back_to_whole_sync_compaction() -> None:
    """更新段为空：切点整理按失败处理、不换入，历史原样交回整段同步压缩（旧摘要与之后的几轮都不丢）。"""

    async def _scenario() -> None:
        registry, recorder = BackgroundCompactRegistry(), _Recorder()
        messages = _history_after_summary()
        reply = AIMessage(content=f"<{HANDOFF_UPDATE_TAG}>\n</{HANDOFF_UPDATE_TAG}>")
        main_llm, standalone = _LLM(reply), _LLM(AIMessage(content="unused"))
        stage = await _stage(registry, messages, main_llm, standalone, recorder)
        assert len(main_llm.calls) == 1 and standalone.calls == []
        assert not stage.handled and not stage.spliced and stage.messages == messages

    asyncio.run(_scenario())


def test_prefix_truncation_refuses_to_split_a_tool_turn_and_keeps_the_catalog() -> None:
    messages = _history(3)
    catalog = SystemMessage(content="subagent catalog")
    wire = [catalog, *messages]
    request = MainPrefixRequest(
        llm=None, system_content="S", wire_history=wire, affinity_conversation_id=None, affinity_epoch=1
    )
    split = request.before(messages[3].id)
    assert split is not None
    truncated, tail = split
    assert truncated.wire_history == [catalog, *messages[:3]] and tail == messages[3:]
    assert request.before("lc_run--missing") is None
    # 切点之后还有前缀里那次工具调用的结果：截断会拆开工具回合，拒绝。
    broken = [*messages[:2], messages[3], messages[2], *messages[4:]]
    assert (
        MainPrefixRequest(
            llm=None, system_content="S", wire_history=broken, affinity_conversation_id=None, affinity_epoch=1
        ).before(messages[3].id)
        is None
    )
