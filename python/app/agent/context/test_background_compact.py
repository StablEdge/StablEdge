"""后台（非阻断）压缩：切点、换入、校验失败、不阻塞、取消、会话隔离（非阻断式上下文压缩设计 §7）。"""

from __future__ import annotations

import asyncio

import pytest

from app.agent.context import background_compact as bg
from app.agent.context.background_compact_constants import (
    UNANCHORED_MESSAGE_KEY,
    CompactDiscardReason,
    CompactJobStatus,
)
from app.agent.context.compact import (
    HARNESS_CHECKPOINT_MARKER,
    SUMMARY_HANDOFF_PREFIX,
    CompactResult,
)
from app.agent.context.compact_cut import (
    cut_note,
    is_anchored_model_message,
    select_cut,
    tail_token_budget,
    take_snapshot,
    unanchored,
)
from app.agent.context.compact_main_prefix import MAIN_PREFIX_PREAMBLE, MainPrefixRequest
from app.agent.context.config import (
    AUTOCOMPACT_TRIGGER_RATIO,
    BACKGROUND_COMPACT_SOFT_RATIO,
    COMPACT_RETAINED_TAIL_RATIO,
    COMPLEX_AUTOCOMPACT_TRIGGER_RATIO,
    COMPLEX_BACKGROUND_COMPACT_SOFT_RATIO,
    MAX_CONSECUTIVE_COMPACT_FAILURES,
)
from app.agent.context.prompt import CUT_NOTE_PREFIX_ONLY
from app.agent.context.tokens import estimate_messages_tokens
from app.primitives.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage, ToolMessage  # noqa: F401

MODEL = "model-a"
WINDOW = 20_000
SUMMARY = "<handoff_state>\n1. User Goal: ship it\n</handoff_state>"


def _iteration(n: int, size: int) -> list[BaseMessage]:
    return [
        AIMessage(content="", id=f"lc_run--{n}", tool_calls=[{"name": "grep", "args": {}, "id": f"call-{n}"}]),
        ToolMessage(content=f"result-{n} " + "x" * size, tool_call_id=f"call-{n}", id=f"tool-{n}"),
    ]


def _history(iterations: int = 6, size: int = 3_000) -> list[BaseMessage]:
    messages: list[BaseMessage] = [HumanMessage(content="修登录 bug", id="seg:1")]
    for n in range(1, iterations + 1):
        messages += _iteration(n, size)
    return messages


def _tail_tokens(messages: list[BaseMessage], cut: int) -> int:
    return sum(estimate_messages_tokens([m]) for m in messages[cut:])


def _ok_result(cut: int) -> CompactResult:
    return CompactResult(
        summary_msg=HumanMessage(content=SUMMARY_HANDOFF_PREFIX + "summary"),
        attachments=[HumanMessage(content="skill attachment")],
        summary_text="summary",
        messages_compacted=cut,
    )


class _LLM:
    def __init__(self, reply: AIMessage | Exception) -> None:
        self.reply = reply
        self.calls: list[list[BaseMessage]] = []

    async def ainvoke(self, messages, config=None):
        self.calls.append(list(messages))
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


class _Engine:
    def __init__(self, llm: _LLM) -> None:
        self.llm = llm

    async def get_model(self, _model_id):
        return self.llm


def test_soft_threshold_is_derived_from_the_configured_window() -> None:
    assert bg.soft_threshold_tokens(WINDOW, AUTOCOMPACT_TRIGGER_RATIO) == int(WINDOW * BACKGROUND_COMPACT_SOFT_RATIO)
    complex_soft = bg.soft_threshold_tokens(WINDOW, COMPLEX_AUTOCOMPACT_TRIGGER_RATIO)
    assert complex_soft == int(WINDOW * COMPLEX_BACKGROUND_COMPACT_SOFT_RATIO)
    soft = bg.soft_threshold_tokens(WINDOW, AUTOCOMPACT_TRIGGER_RATIO)
    hard = int(WINDOW * AUTOCOMPACT_TRIGGER_RATIO)
    assert not bg.in_background_band(soft - 1, context_window=WINDOW, hard_ratio=AUTOCOMPACT_TRIGGER_RATIO)
    assert bg.in_background_band(soft, context_window=WINDOW, hard_ratio=AUTOCOMPACT_TRIGGER_RATIO)
    assert not bg.in_background_band(hard, context_window=WINDOW, hard_ratio=AUTOCOMPACT_TRIGGER_RATIO)
    assert bg.background_compact_eligible(surface="local", unattended=False, standalone=True)
    assert not bg.background_compact_eligible(surface="remote", unattended=False, standalone=True)
    assert not bg.background_compact_eligible(surface="local", unattended=True, standalone=True)
    assert not bg.background_compact_eligible(surface="local", unattended=False, standalone=False)


def test_cut_is_the_smallest_anchored_iteration_within_the_tail_budget() -> None:
    messages = _history()
    cut = select_cut(messages, context_window=WINDOW, soft_ratio=1.0, reserved_tokens=0)
    assert cut is not None
    budget = int(WINDOW * COMPACT_RETAINED_TAIL_RATIO)
    assert is_anchored_model_message(messages[cut])
    assert _tail_tokens(messages, cut) <= budget
    previous = max(i for i in range(1, cut) if is_anchored_model_message(messages[i]))
    assert _tail_tokens(messages, previous) > budget


def test_cut_skips_synthetic_ai_messages_without_anchor() -> None:
    messages = _history(iterations=2, size=10)
    messages += [AIMessage(content="可恢复失败提示", id="0b9c-uuid"), HumanMessage(content="继续")]
    # 极小尾部预算逼出切点（整段装得下时不切）：合成消息不能当切点，退到最后一次真实迭代。
    cut = select_cut(messages, context_window=WINDOW, soft_ratio=1.0, reserved_tokens=0, tail_cap=1)
    assert messages[cut].id == "lc_run--2"
    assert not is_anchored_model_message(messages[-2])


def test_cut_skips_messages_marked_unanchored() -> None:
    """被驳回的迭代、Harness 收尾总结带 lc_run / seg 锚点，但前端没有对应的真实迭代：不当切点。"""
    messages = _history(iterations=2, size=40_000)
    rejected = unanchored(AIMessage(content="虚假的成功声明", id="lc_run--rejected"))
    summary = AIMessage(content="【任务收尾总结】", id="seg:9", additional_kwargs={UNANCHORED_MESSAGE_KEY: True})
    messages += [rejected, HumanMessage(content="重试指引"), summary]
    assert rejected.id == "lc_run--rejected" and not is_anchored_model_message(rejected)
    # 预算放不下任何迭代：没有标记时会退到最后一条 AIMessage（总结），有标记时退到最后一次真实迭代。
    cut = select_cut(messages, context_window=WINDOW, soft_ratio=1.0, reserved_tokens=0)
    assert messages[cut].id == "lc_run--2"


def test_cut_keeps_at_least_the_last_iteration_when_budget_is_too_small() -> None:
    messages = _history(iterations=3, size=40_000)
    cut = select_cut(messages, context_window=WINDOW, soft_ratio=1.0, reserved_tokens=0)
    assert messages[cut].id == "lc_run--3"


def test_reserved_tokens_shrink_the_tail_below_the_soft_line() -> None:
    soft = BACKGROUND_COMPACT_SOFT_RATIO
    full = tail_token_budget(WINDOW, soft, 0)
    shrunk = tail_token_budget(WINDOW, soft, int(WINDOW * soft) - 1_000)
    assert full == int(WINDOW * COMPACT_RETAINED_TAIL_RATIO)
    assert shrunk == 1_000
    messages = _history()
    wide = select_cut(messages, context_window=WINDOW, soft_ratio=soft, reserved_tokens=0)
    narrow = select_cut(messages, context_window=WINDOW, soft_ratio=soft, reserved_tokens=int(WINDOW * soft) - 1_000)
    assert narrow > wide


def test_no_cut_without_anchored_messages() -> None:
    messages = [HumanMessage(content="hi"), AIMessage(content="hello", id="uuid-1")]
    assert select_cut(messages, context_window=WINDOW, soft_ratio=1.0, reserved_tokens=0) is None


def test_cut_note_prefers_tool_call_id_then_quotes_text() -> None:
    assert "`call-1`" in cut_note(_iteration(1, 1)[0])
    note = cut_note(AIMessage(content="我先看一下登录模块的实现", id="lc_run--9"))
    assert "> 我先看一下登录模块的实现" in note


def _ready_registry(messages: list[BaseMessage], cut: int) -> bg.BackgroundCompactRegistry:
    registry = bg.BackgroundCompactRegistry()
    snapshot = take_snapshot(messages, cut, model_id=MODEL, context_window=WINDOW)

    async def _start() -> None:
        async def _runner() -> CompactResult:
            return _ok_result(cut)

        registry.start("ns", snapshot, _runner)
        # 流已把切点翻成前端锚点。
        assert registry.confirm_anchor("ns", snapshot.compaction_id)
        await asyncio.sleep(0)

    asyncio.run(_start())
    return registry


def test_splice_keeps_the_tail_verbatim_after_summary_and_attachments() -> None:
    messages = _history()
    cut = 5
    registry = _ready_registry(messages, cut)
    grown = [*messages, *_iteration(99, 10)]
    outcome = bg.splice_ready(registry, "ns", grown, **_splice_kwargs(_harness_state("todo-1")))
    assert outcome is not None and outcome.discard_reason is None
    spliced = outcome.messages
    assert not any(isinstance(m, SystemMessage) for m in spliced)
    assert spliced[0].content.startswith(SUMMARY_HANDOFF_PREFIX)
    assert spliced[1].content.startswith(HARNESS_CHECKPOINT_MARKER)
    assert spliced[2:] == grown[cut:]
    assert outcome.result is not None
    assert outcome.result.tokens_after == estimate_messages_tokens(spliced)
    assert registry.get("ns") is None


def _harness_state(todo_id: str, index: int = 0) -> dict:
    return {
        "harness": True,
        "plan_id": "plan-1",
        "current_todo_index": index,
        "current_todo_checkpoint": {"todo_id": todo_id, "status": "in_progress"},
    }


def _splice_kwargs(state: dict, *, model_id: str = MODEL, window: int = WINDOW) -> dict:
    return {"state": state, "skill_registry": None, "model_id": model_id, "context_window": window}


def test_splice_rebuilds_attachments_from_the_current_state() -> None:
    """B1：摘要生成期间 todo 推进了，换入注入的是推进后的 checkpoint，不是启动时冻结的。"""
    messages = _history()
    registry = _ready_registry(messages, 5)
    # 后台结果里的旧附件不再使用。
    outcome = bg.splice_ready(registry, "ns", messages, **_splice_kwargs(_harness_state("todo-2", index=1)))
    assert outcome is not None and outcome.result is not None
    checkpoint = outcome.messages[1].content
    assert checkpoint.startswith(HARNESS_CHECKPOINT_MARKER)
    assert '"todo_id":"todo-2"' in checkpoint and '"current_todo_index":1' in checkpoint
    assert all("skill attachment" != m.content for m in outcome.messages)
    assert outcome.result.attachments == [outcome.messages[1]]
    # 换入后的用量计入原样保留的尾部（附带问题 4）。
    assert outcome.result.tokens_after == estimate_messages_tokens(outcome.messages)
    assert outcome.result.tokens_after > estimate_messages_tokens(outcome.messages[:2])


def test_skill_changes_no_longer_discard_the_summary() -> None:
    messages = _history()
    registry = _ready_registry(messages, 5)
    outcome = bg.splice_ready(registry, "ns", messages, **_splice_kwargs({"active_skills": ["pptx"]}))
    assert outcome is not None and outcome.messages is not None


@pytest.mark.parametrize(
    ("mutate", "expected"),
    [
        (lambda m, s: ([HumanMessage(content="edited", id="seg:1"), *m[1:]], s, MODEL, WINDOW), "prefix_changed"),
        (lambda m, s: (m[:3], s, MODEL, WINDOW), "cut_missing"),
        (lambda m, s: (m, s, "model-b", WINDOW), "model_changed"),
        (lambda m, s: (m, s, MODEL, WINDOW * 2), "window_changed"),
    ],
)
def test_validation_failure_discards_without_touching_history(mutate, expected) -> None:
    messages = _history()
    registry = _ready_registry(messages, 5)
    current, state, model_id, window = mutate(messages, {})
    outcome = bg.splice_ready(registry, "ns", current, **_splice_kwargs(state, model_id=model_id, window=window))
    assert outcome is not None
    assert outcome.messages is None
    assert outcome.discard_reason == CompactDiscardReason(expected)
    assert outcome.job.status is CompactJobStatus.DISCARDED
    assert registry.failure_count("ns") == 0
    assert registry.take_discarded("ns") is outcome.job


def test_start_returns_immediately_and_result_arrives_later() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history()
        snapshot = take_snapshot(messages, 5, model_id=MODEL, context_window=WINDOW)
        release = asyncio.Event()

        async def _runner() -> CompactResult:
            await release.wait()
            return _ok_result(5)

        job = registry.start("ns", snapshot, _runner)
        assert job is not None and job.status is CompactJobStatus.RUNNING
        assert registry.start("ns", snapshot, _runner) is None
        assert registry.take_ready("ns") is None
        assert await registry.wait("ns", timeout=0.01) is None
        assert registry.get("ns") is job
        release.set()
        # 前端还没登记切点（锚点未确认）：就绪也不换入。
        assert await registry.wait("ns", timeout=1) is None
        assert job.status is CompactJobStatus.READY and registry.get("ns") is job
        registry.confirm_anchor("ns", snapshot.compaction_id)
        assert registry.take_ready("ns") is job
        assert job.status is CompactJobStatus.READY

    asyncio.run(_scenario())


def test_cancel_discards_without_counting_a_failure() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        snapshot = take_snapshot(_history(), 5, model_id=MODEL, context_window=WINDOW)

        async def _runner() -> CompactResult:
            await asyncio.Event().wait()
            return _ok_result(5)

        job = registry.start("ns", snapshot, _runner)
        await asyncio.sleep(0)
        assert registry.cancel("ns") is job
        await asyncio.sleep(0)
        assert job.task.cancelled()
        assert job.discard_reason is CompactDiscardReason.CANCELLED
        assert registry.get("ns") is None
        assert registry.failure_count("ns") == 0

    asyncio.run(_scenario())


def test_failures_are_counted_per_session_and_transient_errors_are_free() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        snapshot = take_snapshot(_history(), 5, model_id=MODEL, context_window=WINDOW)

        async def _broken() -> CompactResult:
            raise ValueError("bad request")

        async def _rate_limited() -> CompactResult:
            raise TimeoutError("read timed out")

        registry.start("a", snapshot, _broken)
        registry.start("b", snapshot, _rate_limited)
        await asyncio.sleep(0.01)
        assert registry.failure_count("a") == 1
        assert registry.failure_count("b") == 0
        assert registry.take_discarded("a").discard_reason is CompactDiscardReason.FAILED
        assert registry.take_discarded("b").discard_reason is CompactDiscardReason.TRANSIENT

    asyncio.run(_scenario())


# 端到端用例用常见窗口：小窗口下「摘要预留」就吃满软线，尾部只剩最后一次迭代。
E2E_WINDOW = 200_000
E2E_ITERATION_CHARS = 30_000


def _start(registry, messages, llm: _LLM, *, main_prefix: MainPrefixRequest | None = None):
    return bg.start_background_compact(
        registry,
        "ns",
        messages,
        state={},
        engine=_Engine(llm),
        model_id=MODEL,
        context_window=E2E_WINDOW,
        hard_ratio=AUTOCOMPACT_TRIGGER_RATIO,
        tokens_before=estimate_messages_tokens(messages),
        main_prefix=main_prefix,
    )


def test_standalone_summary_only_sends_the_prefix_before_the_cut() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history(size=E2E_ITERATION_CHARS)
        llm = _LLM(AIMessage(content=SUMMARY))
        job = _start(registry, messages, llm)
        assert job is not None
        registry.confirm_anchor("ns", job.snapshot.compaction_id)
        await asyncio.wait({job.task}, timeout=1)
        cut = job.snapshot.cut
        assert 1 < cut < len(messages) - 2
        sent = "\n".join(str(m.content) for m in llm.calls[0])
        assert "result-1" in sent
        assert f"result-{(cut + 1) // 2}" not in sent
        outcome = bg.splice_ready(registry, "ns", messages, **_splice_kwargs({}, window=E2E_WINDOW))
        # state 里没有技能，摘要后没有附件：summary + 尾部（方案甲不再发分界标记）。
        assert outcome.messages[1:] == messages[cut:]
        assert "ship it" in outcome.messages[0].content

    asyncio.run(_scenario())


def test_main_prefix_summary_sends_only_the_wire_prefix_before_the_cut() -> None:
    """V7-1：主前缀请求只发切点之前的 wire 历史 + 指令；尾部原样保留，不进摘要请求。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history(size=E2E_ITERATION_CHARS)
        main_llm = _LLM(AIMessage(content=SUMMARY))
        standalone = _LLM(AIMessage(content="unused"))
        request = MainPrefixRequest(
            llm=main_llm,
            system_content="MAIN SYSTEM",
            wire_history=list(messages),
            affinity_conversation_id=None,
            affinity_epoch=1,
        )
        job = _start(registry, messages, standalone, main_prefix=request)
        await asyncio.wait({job.task}, timeout=1)
        sent = main_llm.calls[0]
        instruction = sent[-1].content
        assert instruction.startswith(MAIN_PREFIX_PREAMBLE)
        assert CUT_NOTE_PREFIX_ONLY in instruction
        assert sent[1:-1] == messages[: job.snapshot.cut]
        assert standalone.calls == []

    asyncio.run(_scenario())


def test_main_prefix_without_the_cut_in_wire_keeps_the_whole_prefix_and_the_cut_note() -> None:
    """wire 里找不到切点（id 对不上）：不截断，整段前缀 + 切点说明，旧行为兜底。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history(size=E2E_ITERATION_CHARS)
        wire = [message.model_copy(update={"id": None}) for message in messages]
        main_llm = _LLM(AIMessage(content=SUMMARY))
        request = MainPrefixRequest(
            llm=main_llm,
            system_content="MAIN SYSTEM",
            wire_history=wire,
            affinity_conversation_id=None,
            affinity_epoch=1,
        )
        job = _start(registry, messages, _LLM(AIMessage(content="unused")), main_prefix=request)
        await asyncio.wait({job.task}, timeout=1)
        sent = main_llm.calls[0]
        assert sent[1:-1] == wire
        assert f"`{messages[job.snapshot.cut].tool_calls[0]['id']}`" in sent[-1].content

    asyncio.run(_scenario())


def test_circuit_breaker_and_single_job_per_session() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        messages = _history(size=E2E_ITERATION_CHARS)  # 要超出尾部预算：整段装得下时选不出切点
        llm = _LLM(AIMessage(content=SUMMARY))
        registry._failures["ns"] = MAX_CONSECUTIVE_COMPACT_FAILURES
        assert _start(registry, messages, llm) is None
        registry._failures.clear()
        first = _start(registry, messages, llm)
        assert first is not None
        assert _start(registry, messages, llm) is None
        await asyncio.wait({first.task}, timeout=1)

    asyncio.run(_scenario())
