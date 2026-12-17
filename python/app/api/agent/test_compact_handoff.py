"""后台压缩的轮后送达：锚点已确认的任务轮末移交 worker 通道，按 kind=compaction 认领（设计 §5.2）。"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator

import pytest

from app.agent.context import background_compact as bc
from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_COMPACTION_ID,
    COMPACT_PAYLOAD_CUT_ANCHOR,
    CompactJobStatus,
)
from app.agent.context.compact import CompactResult
from app.agent.context.compact_constants import (
    COMPACT_PAYLOAD_ACTIVE_SKILLS,
    COMPACT_PAYLOAD_REISSUE_HEAD,
    COMPACT_PAYLOAD_TOKENS_AFTER,
    COMPACT_PAYLOAD_TOKENS_BEFORE,
)
from app.agent.context.compact_cut import take_snapshot
from app.agent.context.compact_result import (
    COMPACT_PAYLOAD_ATTACHMENTS_TEXT,
    COMPACT_PAYLOAD_CACHE_EPOCH,
    COMPACT_PAYLOAD_SUMMARY_TEXT,
)
from app.agent.context.tokens import estimate_messages_tokens
from app.api.agent import compact_handoff
from app.api.agent.compact_stream import end_background_turn, turn_end_frames
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from app.tools import delegate_background as bg

NS = "thread-handoff"
OWNER = "stream-1"
ANCHOR = {"seq": 7}
SUMMARY = "之前在修登录 bug"
MESSAGES = [
    HumanMessage(content="修登录 bug", id="seg:1"),
    AIMessage(content="", id="lc_run--1", tool_calls=[{"name": "grep", "args": {}, "id": "call-1"}]),
    ToolMessage(content="result-1", tool_call_id="call-1"),
]


@pytest.fixture(autouse=True)
def _clean(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    bg.reset_for_tests()
    # 附件按 note_latest 记下的 state 生成：用 state 里的标记区分是哪一次的 state。
    monkeypatch.setattr(
        bc,
        "post_compact_attachments",
        lambda state, _registry: [HumanMessage(content=f"attachment:{state.get('marker', '')}")],
    )
    yield
    bg.reset_for_tests()


def _result() -> CompactResult:
    return CompactResult(
        summary_msg=HumanMessage(content=SUMMARY),
        summary_text=SUMMARY,
        messages_compacted=2,
        tokens_before=900,
    )


def _start(
    registry: bc.BackgroundCompactRegistry,
    gate: asyncio.Event,
    outcome: CompactResult | BaseException,
    *,
    confirm: bool = True,
) -> bc.CompactJob:
    snapshot = take_snapshot(MESSAGES, 1, model_id="model-a", context_window=20_000)

    async def _runner() -> CompactResult:
        await gate.wait()
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome

    job = registry.start(NS, snapshot, _runner, owner=OWNER)
    assert job is not None
    if confirm:
        assert registry.confirm_anchor(NS, snapshot.compaction_id, ANCHOR)
    registry.note_latest(NS, {"marker": "latest", "cache_epoch": 3}, None)
    return job


async def _settle_tasks() -> None:
    for _ in range(3):
        await asyncio.sleep(0)


def test_running_job_is_handed_off_and_claimable_after_it_finishes() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        job = _start(registry, gate, _result())
        assert turn_end_frames(NS, OWNER, registry) == []
        # 移出登记表：下一轮节点入口不再取它，同会话可再启动新任务。
        assert registry.get(NS) is None
        assert bg.snapshot(NS, 0)["compactions"] == 0
        assert [item["kind"] for item in bg.snapshot(NS, 0)["running"]] == [bg.KIND_COMPACTION]

        gate.set()
        await _settle_tasks()
        assert job.task.done() and registry.get(NS) is None
        snap = bg.snapshot(NS, 0)
        assert snap["compactions"] == 1 and snap["undelivered"] == 0

        claim_id, results = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        assert claim_id and len(results) == 1
        payload = results[0]["payload"]
        assert payload[COMPACT_PAYLOAD_SUMMARY_TEXT] == SUMMARY
        assert payload[COMPACT_PAYLOAD_COMPACTION_ID] == job.snapshot.compaction_id
        assert payload[COMPACT_PAYLOAD_CUT_ANCHOR] == ANCHOR
        assert payload[COMPACT_PAYLOAD_CACHE_EPOCH] == 3
        assert payload[COMPACT_PAYLOAD_ATTACHMENTS_TEXT] == "attachment:latest"
        assert bg.settle_claim(NS, claim_id, delivered=True) == 1
        assert bg.snapshot(NS, 0)["compactions"] == 0

    asyncio.run(_scenario())


def test_ready_job_is_delivered_immediately() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        _start(registry, gate, _result())
        await _settle_tasks()
        end_background_turn(NS, OWNER, registry)
        assert bg.snapshot(NS, 0)["compactions"] == 1
        _, results = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        assert results[0]["payload"][COMPACT_PAYLOAD_SUMMARY_TEXT] == SUMMARY

    asyncio.run(_scenario())


def test_unconfirmed_job_is_still_discarded_at_turn_end() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        job = _start(registry, asyncio.Event(), _result(), confirm=False)
        frames = turn_end_frames(NS, OWNER, registry)
        assert len(frames) == 1 and "turn_ended" in frames[0]
        assert bg.snapshot(NS, 0)["running"] == []
        await _settle_tasks()
        assert job.task.cancelled()

    asyncio.run(_scenario())


@pytest.mark.parametrize("outcome", [CompactResult(failed=True), RuntimeError("boom")])
def test_failed_post_turn_job_is_withdrawn(outcome: CompactResult | BaseException) -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        _start(registry, gate, outcome)
        turn_end_frames(NS, OWNER, registry)
        gate.set()
        await _settle_tasks()
        snap = bg.snapshot(NS, 0)
        assert snap["running"] == [] and snap["compactions"] == 0
        assert bg.claim_finished(NS, kind=bg.KIND_COMPACTION)[1] == []

    asyncio.run(_scenario())


def test_cancelled_post_turn_job_is_withdrawn_and_aclose_cancels_handed_off_jobs() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        job = _start(registry, asyncio.Event(), _result())
        turn_end_frames(NS, OWNER, registry)
        await registry.aclose()
        await _settle_tasks()
        assert job.task.cancelled()
        assert bg.snapshot(NS, 0)["running"] == []

    asyncio.run(_scenario())


def test_compaction_results_never_reach_the_conversation() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        assert bg.take_finished(NS) == []
        assert bg.claim_finished(NS)[1] == []
        assert not bg.has_undelivered(NS)
        assert bg.snapshot(NS, 0)["compactions"] == 1

    asyncio.run(_scenario())


def test_discarded_settlement_is_not_delivered_again() -> None:
    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        claim_id, _ = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        assert bg.settle_claim(NS, claim_id, delivered=False, discard=True) == 1
        assert bg.snapshot(NS, 0)["compactions"] == 0
        assert bg.claim_finished(NS, kind=bg.KIND_COMPACTION)[1] == []

    asyncio.run(_scenario())


def test_released_claim_can_be_claimed_again() -> None:
    """认领时对话已忙：前端 settle(delivered=false) 释放，下次再认领。"""

    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        claim_id, _ = bg.claim_finished(NS, kind=bg.KIND_COMPACTION)
        bg.settle_claim(NS, claim_id, delivered=False)
        assert len(bg.claim_finished(NS, kind=bg.KIND_COMPACTION)[1]) == 1

    asyncio.run(_scenario())


def test_worker_routes_claim_by_kind_without_content_and_settle_discard(monkeypatch: pytest.MonkeyPatch) -> None:
    """路由层：按 kind 认领的压缩结果不拼进对话正文（content 为空）；discard 结算后不再送达。"""
    from app.api.agent import worker_routes

    monkeypatch.setattr(worker_routes, "require_host_internal", lambda _request: None)

    async def _scenario() -> None:
        registry = bc.BackgroundCompactRegistry()
        gate = asyncio.Event()
        gate.set()
        _start(registry, gate, _result())
        await _settle_tasks()
        turn_end_frames(NS, OWNER, registry)
        default = await worker_routes.claim_workers(worker_routes.WorkersClaimRequest(thread_id=NS), None)
        assert default["data"]["results"] == []
        claimed = await worker_routes.claim_workers(
            worker_routes.WorkersClaimRequest(thread_id=NS, kind=bg.KIND_COMPACTION), None
        )
        data = claimed["data"]
        assert len(data["results"]) == 1 and data["content"] == ""
        settle = worker_routes.WorkersSettleRequest(
            thread_id=NS, claim_id=data["claim_id"], delivered=False, discard=True
        )
        assert (await worker_routes.settle_workers(settle, None))["data"]["settled"] == 1
        assert bg.snapshot(NS, 0)["compactions"] == 0

    asyncio.run(_scenario())


def test_post_turn_payload_defaults_cache_epoch_without_latest_state() -> None:
    snapshot = take_snapshot(MESSAGES, 1, model_id="model-a", context_window=20_000)
    job = bc.CompactJob(namespace=NS, snapshot=snapshot, cut_anchor=ANCHOR)
    payload = compact_handoff.post_turn_payload(job, _result())
    assert payload[COMPACT_PAYLOAD_CACHE_EPOCH] == 1
    assert payload[COMPACT_PAYLOAD_CUT_ANCHOR] == ANCHOR


def test_post_turn_payload_reports_whole_context_tokens_like_in_turn_splice() -> None:
    """轮后送达与轮内换入同口径：前后都是整段上下文（含 system 与工具），按轮末最后一次节点入口算。"""
    fixed = 30_000
    snapshot = take_snapshot(MESSAGES, 1, model_id="model-a", context_window=20_000)
    job = bc.CompactJob(namespace=NS, snapshot=snapshot, cut_anchor=ANCHOR)
    tokens = fixed + estimate_messages_tokens(MESSAGES)
    job.latest_messages, job.latest_tokens = list(MESSAGES), tokens
    payload = compact_handoff.post_turn_payload(job, _result())
    spliced = [HumanMessage(content=SUMMARY), HumanMessage(content="attachment:"), *MESSAGES[1:]]
    assert payload[COMPACT_PAYLOAD_TOKENS_BEFORE] == tokens
    assert payload[COMPACT_PAYLOAD_TOKENS_AFTER] == fixed + estimate_messages_tokens(spliced)


def test_post_turn_payload_persists_active_skills_without_reissued_head() -> None:
    """轮后送达也随摘要存下激活技能名单，下一轮重建并回；轮已结束不补发 head（方案甲 §4.6）。"""
    snapshot = take_snapshot(MESSAGES, 1, model_id="model-a", context_window=20_000)
    job = bc.CompactJob(namespace=NS, snapshot=snapshot, cut_anchor=ANCHOR)
    job.latest_state = {"active_skills": ["skill-b", "skill-a"]}
    payload = compact_handoff.post_turn_payload(job, _result())
    assert payload[COMPACT_PAYLOAD_ACTIVE_SKILLS] == ["skill-a", "skill-b"]
    assert COMPACT_PAYLOAD_REISSUE_HEAD not in payload
