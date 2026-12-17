"""0.4.5 §2.十八：增量 / 合并写法接进三条整理路径（后台、手动、整段同步）后的行为与缓存前缀回归。"""

from __future__ import annotations

import asyncio
from unittest.mock import patch

import pytest

from app.agent.context import background_compact as bg
from app.agent.context import compact as compact_mod
from app.agent.context.background_compact_constants import CompactDiscardReason
from app.agent.context.compact import compact_conversation, summary_call_for
from app.agent.context.compact_constants import SUMMARY_HANDOFF_PREFIX
from app.agent.context.compact_main_prefix import MainPrefixRequest, summarize_with_main_prefix
from app.agent.context.compact_summary_budget import (
    COMPACT_SUMMARY_UPDATE_HEADER,
    COMPACT_SUMMARY_UPDATE_SEPARATOR,
    HANDOFF_UPDATE_TAG,
    SummaryMode,
    as_merge,
    full_plan,
)
from app.agent.context.compact_summary_text import plan_for_history
from app.agent.context.config import AUTOCOMPACT_TRIGGER_RATIO, MANUAL_COMPACT_TAIL_TOKENS
from app.agent.context.prompt import COMPACT_MERGE_HINT, HANDOFF_SUMMARY_PREFIX
from app.agent.context.tokens import estimate_messages_tokens
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage

MODEL = "model-a"
WINDOW = 200_000
SMALL_WINDOW = 32_000
ITERATION_CHARS = 30_000
PRIOR = HANDOFF_SUMMARY_PREFIX + "1. User Goal: 读完 big.log\n8. Remaining Steps: 读第 3 段"
UPDATE = "2. Current Task State: 第 6 段\n8. Remaining Steps: 读第 7 段\n9. Exact Latest User Intent: 继续"
UPDATE_REPLY = f"<{HANDOFF_UPDATE_TAG}>\n{UPDATE}\n</{HANDOFF_UPDATE_TAG}>"
FULL_REPLY = "<handoff_state>\n1. User Goal: 合并后\n</handoff_state>"
EMPTY_UPDATE_REPLY = f"<{HANDOFF_UPDATE_TAG}>\n</{HANDOFF_UPDATE_TAG}>"


class _LLM:
    def __init__(self, reply: str) -> None:
        self.reply = reply
        self.calls: list[list[BaseMessage]] = []

    async def ainvoke(self, messages, config=None):
        self.calls.append(list(messages))
        return AIMessage(content=self.reply)


class _Engine:
    def __init__(self, llm: _LLM) -> None:
        self.llm = llm

    async def get_model(self, _model_id):
        return self.llm


def _history(iterations: int = 6, size: int = ITERATION_CHARS) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content=SUMMARY_HANDOFF_PREFIX + PRIOR, id="seg:1")]
    for n in range(1, iterations + 1):
        messages += [
            AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "read", "args": {}, "id": f"c{n}"}]),
            ToolMessage(content=f"part-{n} " + "x" * size, tool_call_id=f"c{n}", id=f"tool-{n}"),
        ]
    return messages


def _request(llm: _LLM, wire: list[BaseMessage]) -> MainPrefixRequest:
    return MainPrefixRequest(
        llm=llm, system_content="MAIN SYSTEM", wire_history=list(wire), affinity_conversation_id=None, affinity_epoch=1
    )


def _start(registry, messages, llm: _LLM, *, main_prefix=None, tail_cap=None):
    return bg.start_background_compact(
        registry,
        "ns",
        messages,
        state={},
        engine=_Engine(llm),
        model_id=MODEL,
        context_window=WINDOW,
        hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
        tokens_before=estimate_messages_tokens(messages),
        main_prefix=main_prefix,
        tail_cap=tail_cap,
    )


def test_main_prefix_requests_differ_only_in_the_last_instruction_across_modes() -> None:
    """缓存回归：全量 / 增量 / 合并发出的主前缀请求，除最后一条指令外逐项相等。"""
    wire = _history(2, 100)
    incremental = plan_for_history(wire, WINDOW, consolidate=False)
    plans = [full_plan(WINDOW), incremental, as_merge(incremental, WINDOW)]
    assert [plan.mode for plan in plans] == [SummaryMode.FULL, SummaryMode.INCREMENTAL, SummaryMode.MERGE]
    sent: list[list[BaseMessage]] = []
    for plan in plans:
        llm = _LLM(FULL_REPLY)
        asyncio.run(
            summarize_with_main_prefix(
                _request(llm, wire),
                capability=None,
                base_namespace="ns",
                model_id=MODEL,
                thread_id="ns",
                tokens_before=1_000,
                context_window=WINDOW,
                cut_note="CUT",
                plan=plan,
            )
        )
        sent.append(llm.calls[0])
    assert sent[0][0] == SystemMessage(content="MAIN SYSTEM") and sent[0][1:-1] == wire
    assert sent[0][:-1] == sent[1][:-1] == sent[2][:-1]
    instructions = [messages[-1].content for messages in sent]
    assert len(set(instructions)) == len(plans)
    assert f"<{HANDOFF_UPDATE_TAG}>" in instructions[1] and COMPACT_MERGE_HINT in instructions[2]


def test_background_compaction_appends_an_update_after_the_prior_summary() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history()
        main_llm = _LLM(UPDATE_REPLY)
        job = _start(registry, messages, _LLM("unused"), main_prefix=_request(main_llm, messages))
        await asyncio.wait({job.task}, timeout=1)
        sent = main_llm.calls[0]
        # 旧摘要仍在 wire 前缀里（缓存照常命中），指令要求只写更新段。
        assert sent[1] == messages[0] and f"<{HANDOFF_UPDATE_TAG}>" in sent[-1].content
        result = job.task.result()
        expected = PRIOR + COMPACT_SUMMARY_UPDATE_SEPARATOR + COMPACT_SUMMARY_UPDATE_HEADER + UPDATE
        assert result.summary_text == expected
        assert result.summary_msg.content == SUMMARY_HANDOFF_PREFIX + expected

    asyncio.run(_scenario())


def test_empty_background_update_is_discarded_as_a_failure_and_history_is_kept() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history()
        main_llm = _LLM(EMPTY_UPDATE_REPLY)
        job = _start(registry, messages, _LLM("unused"), main_prefix=_request(main_llm, messages))
        await asyncio.wait({job.task}, timeout=1)
        assert bg.splice_ready(registry, "ns", messages, state={}, skill_registry=None, model_id=MODEL,
                               context_window=WINDOW) is None  # fmt: skip
        assert job.discard_reason is CompactDiscardReason.FAILED
        assert registry.failure_count("ns") == 1

    asyncio.run(_scenario())


def test_manual_compaction_always_merges() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history()
        main_llm = _LLM(FULL_REPLY)
        job = _start(
            registry, messages, _LLM("unused"), main_prefix=_request(main_llm, messages),
            tail_cap=MANUAL_COMPACT_TAIL_TOKENS,
        )  # fmt: skip
        await asyncio.wait({job.task}, timeout=1)
        assert COMPACT_MERGE_HINT in main_llm.calls[0][-1].content
        assert job.task.result().summary_text == HANDOFF_SUMMARY_PREFIX + "1. User Goal: 合并后"

    asyncio.run(_scenario())


def _many_turns_after_summary(turns: int = 30, chars: int = 5_000) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content=SUMMARY_HANDOFF_PREFIX + PRIOR, id="seg:1")]
    for n in range(turns):
        messages += [HumanMessage(content=f"问题 {n}"), AIMessage(content=f"回答 {n} " + "y" * chars)]
    return messages


def test_standalone_request_restores_a_trimmed_prior_and_merges() -> None:
    """独立请求按字符预算裁掉了开头的旧摘要：放回请求开头并降级为合并，增量不会漏掉被裁的几轮。"""
    messages = _many_turns_after_summary()
    standalone = _LLM(FULL_REPLY)
    call = summary_call_for({}, model_id=MODEL, context_window=SMALL_WINDOW, tokens_before=1)
    messages.append(AIMessage(content="", id="lc_run--x", tool_calls=[{"name": "read", "args": {}, "id": "cx"}]))
    messages.append(ToolMessage(content="tail", tool_call_id="cx"))
    cut = len(messages) - 2
    result = asyncio.run(bg.summarize_prefix(messages, cut, _Engine(standalone), call))
    sent = standalone.calls[0]
    assert sent[1] == HumanMessage(content=SUMMARY_HANDOFF_PREFIX + PRIOR)
    assert len(sent) - 2 < cut  # 裁剪确实发生过
    assert COMPACT_MERGE_HINT in sent[-1].content
    assert result.summary_text == HANDOFF_SUMMARY_PREFIX + "1. User Goal: 合并后"


@pytest.mark.parametrize("state", [{}, {"subagent_worker_id": "w1", "subagent_capability": "operable"}])
def test_sync_compaction_merges_and_restores_a_trimmed_prior(state: dict) -> None:
    """整段同步压缩（含子代理）一律合并；旧摘要被裁时同样放回开头。"""
    standalone = _LLM(FULL_REPLY)
    with patch.object(compact_mod, "record_compaction") as record:
        result = asyncio.run(
            compact_conversation(
                _many_turns_after_summary(), _Engine(standalone), state, model_id=MODEL, context_window=SMALL_WINDOW
            )
        )
    sent = standalone.calls[0]
    assert not result.failed
    assert sent[1] == HumanMessage(content=SUMMARY_HANDOFF_PREFIX + PRIOR)
    assert COMPACT_MERGE_HINT in sent[-1].content
    diagnostics = record.call_args.kwargs["diagnostics"]
    assert diagnostics["summary_mode"] == "merge" and diagnostics["summary_applied_mode"] == "merge"


def test_empty_sync_reply_takes_the_conservative_path() -> None:
    with patch.object(compact_mod, "record_compaction"):
        result = asyncio.run(
            compact_conversation(_history(2, 100), _Engine(_LLM("  ")), {}, model_id=MODEL, context_window=WINDOW)
        )
    assert result.failed and result.conservative_messages
