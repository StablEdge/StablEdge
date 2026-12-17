"""后台压缩事件翻译：cut_message_id → cut_anchor，不外发原始消息 id；翻译失败与轮末都作废任务。"""

from __future__ import annotations

import asyncio
import json

from app.agent.context import background_compact as bg
from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_CUT_ANCHOR,
    COMPACT_PAYLOAD_CUT_MESSAGE_ID,
    CUSTOM_EVENT_COMPACT_APPLIED,
    CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
    CUSTOM_EVENT_COMPACT_DISCARDED,
    CompactDiscardReason,
    CompactJobStatus,
)
from app.agent.context.compact import CompactResult
from app.agent.context.compact_cut import take_snapshot
from app.api.agent.compact_stream import background_compact_frame, cut_anchor, end_background_turn, turn_end_frames
from app.api.agent.sse import SSE
from app.primitives.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

RUNS = {"run-2": "stream:model-iteration:2"}
NS = "thread-1"
MESSAGES = [
    HumanMessage(content="修登录 bug", id="seg:1"),
    AIMessage(content="", id="lc_run--1", tool_calls=[{"name": "grep", "args": {}, "id": "call-1"}]),
    ToolMessage(content="result-1", tool_call_id="call-1"),
]


def _frame(
    name: str,
    payload: dict,
    registry: bg.BackgroundCompactRegistry | None = None,
    *,
    stream_id: str | None = "stream-1",
):
    return background_compact_frame(
        name,
        payload,
        RUNS,
        namespace=NS,
        stream_id=stream_id,
        registry=registry or bg.BackgroundCompactRegistry(),
    )


def _parse(frame: str) -> dict:
    return json.loads(frame[len("data: ") :])


def _running_job(registry: bg.BackgroundCompactRegistry, *, owner: str | None, namespace: str = NS) -> bg.CompactJob:
    snapshot = take_snapshot(MESSAGES, 1, model_id="model-a", context_window=20_000)

    async def _runner() -> CompactResult:
        await asyncio.Event().wait()
        return CompactResult()

    job = registry.start(namespace, snapshot, _runner, owner=owner)
    assert job is not None
    return job


def test_segment_and_model_run_ids_become_anchors() -> None:
    assert cut_anchor("seg:42", RUNS) == {"seq": 42}
    assert cut_anchor("lc_run--run-2", RUNS) == {"model_iteration_id": "stream:model-iteration:2"}
    # 非流式生成：LangChain 在 run_id 后追加 generation 序号。
    assert cut_anchor("lc_run--run-2-0", RUNS) == {"model_iteration_id": "stream:model-iteration:2"}
    assert cut_anchor("lc_run--run-2-x", RUNS) is None
    assert cut_anchor("lc_run--unknown", RUNS) is None
    assert cut_anchor("seg:abc", RUNS) is None
    assert cut_anchor("uuid-1", RUNS) is None


def test_frames_drop_the_raw_message_id() -> None:
    event, fields = _frame(
        CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
        {"compaction_id": "c1", COMPACT_PAYLOAD_CUT_MESSAGE_ID: "lc_run--run-2"},
    )
    assert event == SSE.COMPACT_BACKGROUND_STARTED
    assert COMPACT_PAYLOAD_CUT_MESSAGE_ID not in fields
    assert fields[COMPACT_PAYLOAD_CUT_ANCHOR] == {"model_iteration_id": "stream:model-iteration:2"}

    event, fields = _frame(CUSTOM_EVENT_COMPACT_APPLIED, {"compaction_id": "c1", COMPACT_PAYLOAD_CUT_MESSAGE_ID: "x"})
    assert event == SSE.COMPACT_APPLIED and COMPACT_PAYLOAD_CUT_ANCHOR not in fields

    event, fields = _frame(CUSTOM_EVENT_COMPACT_DISCARDED, {"compaction_id": "c1"})
    assert event == SSE.COMPACT_DISCARDED and fields == {"compaction_id": "c1"}
    assert _frame("compact_done", {}) is None


def test_started_frame_confirms_the_anchor_so_the_job_can_be_spliced() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        job = _running_job(registry, owner="stream-1")
        payload = {"compaction_id": job.snapshot.compaction_id, COMPACT_PAYLOAD_CUT_MESSAGE_ID: "seg:7"}
        event, fields = _frame(CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED, payload, registry)
        assert event == SSE.COMPACT_BACKGROUND_STARTED and fields[COMPACT_PAYLOAD_CUT_ANCHOR] == {"seq": 7}
        assert job.anchor_confirmed and registry.get(NS) is job
        registry.cancel(NS)

    asyncio.run(_scenario())


def test_unmapped_anchor_abandons_the_job_and_sends_discarded_instead() -> None:
    """翻不出锚点：前端不会登记暂存，sidecar 也不能换入，任务作废并改发 compact_discarded。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        job = _running_job(registry, owner="stream-1")
        payload = {"compaction_id": job.snapshot.compaction_id, COMPACT_PAYLOAD_CUT_MESSAGE_ID: "lc_run--unknown"}
        event, fields = _frame(CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED, payload, registry)
        assert event == SSE.COMPACT_DISCARDED
        assert fields == {"compaction_id": job.snapshot.compaction_id, "reason": "anchor_unmapped"}
        assert registry.get(NS) is None and job.status is CompactJobStatus.DISCARDED
        # 已随本帧通知前端：不再留给节点补发，也不计失败。
        assert registry.take_discarded(NS) is None and registry.failure_count(NS) == 0
        await asyncio.sleep(0)
        assert job.task.cancelled()

    asyncio.run(_scenario())


def test_without_stream_id_model_iteration_anchors_are_not_sent() -> None:
    """没有 stream_id 时迭代 id 退回 thread_id 前缀、跨轮重名：不发锚点，任务按 anchor_unmapped 作废。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        job = _running_job(registry, owner=None)
        payload = {"compaction_id": job.snapshot.compaction_id, COMPACT_PAYLOAD_CUT_MESSAGE_ID: "lc_run--run-2"}
        event, fields = _frame(CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED, payload, registry, stream_id=None)
        assert event == SSE.COMPACT_DISCARDED and fields["reason"] == "anchor_unmapped"
        assert registry.get(NS) is None
        # 前端下发的历史消息锚点不依赖 stream_id，照常翻译。
        _, seg_fields = _frame(CUSTOM_EVENT_COMPACT_APPLIED, {COMPACT_PAYLOAD_CUT_MESSAGE_ID: "seg:3"}, stream_id=None)
        assert seg_fields[COMPACT_PAYLOAD_CUT_ANCHOR] == {"seq": 3}

    asyncio.run(_scenario())


def test_turn_end_cancels_the_streams_job_and_emits_discarded() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        job = _running_job(registry, owner="stream-1")
        frames = [_parse(frame) for frame in turn_end_frames(NS, "stream-1", registry)]
        assert frames == [
            {"type": SSE.COMPACT_DISCARDED, "compaction_id": job.snapshot.compaction_id, "reason": "turn_ended"}
        ]
        assert registry.get(NS) is None and registry.take_discarded(NS) is None
        assert job.discard_reason is CompactDiscardReason.TURN_ENDED and registry.failure_count(NS) == 0
        await asyncio.sleep(0)
        assert job.task.cancelled()
        assert turn_end_frames(NS, "stream-1", registry) == []

    asyncio.run(_scenario())


def test_turn_end_flushes_a_pending_discard_of_the_same_stream() -> None:
    """节点刚丢弃、还没来得及补发 compact_discarded 就收尾了：收尾时补上。"""

    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        job = _running_job(registry, owner="stream-1")
        registry.discard(job, CompactDiscardReason.PREFIX_CHANGED)
        frames = [_parse(frame) for frame in turn_end_frames(NS, "stream-1", registry)]
        assert [frame["reason"] for frame in frames] == ["prefix_changed"]

    asyncio.run(_scenario())


def test_turn_end_leaves_jobs_of_other_streams_alone() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        job = _running_job(registry, owner="stream-2")
        assert turn_end_frames(NS, "stream-1", registry) == []
        assert registry.get(NS) is job
        registry.cancel(NS)

    asyncio.run(_scenario())


def test_closed_stream_still_cleans_up_the_registry() -> None:
    async def _scenario() -> None:
        registry = bg.BackgroundCompactRegistry()
        job = _running_job(registry, owner="stream-1")
        end_background_turn(NS, "stream-1", registry)
        assert registry.get(NS) is None and registry.take_discarded(NS) is None
        await asyncio.sleep(0)
        assert job.task.cancelled()

    asyncio.run(_scenario())
