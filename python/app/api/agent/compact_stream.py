"""后台压缩事件的流翻译：把切点消息 id 换成前端可定位的 ``cut_anchor``（非阻断式上下文压缩设计 §5.1）。

- ``seg:<seq>``：前端下发的历史消息，锚点为 ``{"seq": <seq>}``；
- ``lc_run--<run_id>``：本轮模型产出的消息，``run_id`` 是总线 ``model_start`` 的 run id，
  换成该次迭代的 ``model_iteration_id``。重试时最终消息的 id 指向成功的那次 run。
  请求没带 stream_id 时 ``model_iteration_id`` 退回 thread_id 前缀、跨轮会重名，这类锚点不发。

两端不分叉（§5.2）：

- ``compact_background_started`` 翻译成功才确认任务（``confirm_anchor``），之后才可换入；翻不出锚点
  就作废任务（``abandon``），改发 ``compact_discarded``，前端不登记、sidecar 也不换入。
- 流结束（done / error / 取消）时，锚点已确认、尚未换入的任务移交轮后送达（``compact_handoff``），不发帧，
  前端保留暂存等认领；其余作废并补发 ``compact_discarded``（``turn_end_frames``）。
  流已关闭发不出去时 ``end_background_turn`` 同样先移交、再清理登记表。
"""

from __future__ import annotations

from typing import Any

from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_COMPACTION_ID,
    COMPACT_PAYLOAD_CUT_ANCHOR,
    COMPACT_PAYLOAD_CUT_MESSAGE_ID,
    CUSTOM_EVENT_COMPACT_APPLIED,
    CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED,
    CUSTOM_EVENT_COMPACT_DISCARDED,
    CUT_ANCHOR_MODEL_ITERATION_ID,
    CUT_ANCHOR_SEQ,
    MODEL_RUN_MESSAGE_ID_PREFIX,
    RUN_GENERATION_SEPARATOR,
    SEGMENT_MESSAGE_ID_PREFIX,
    CompactDiscardReason,
)
from app.agent.context.compact import COMPACT_PAYLOAD_REASON
from app.agent.context.compact_registry import BackgroundCompactRegistry, background_compact_registry

from .compact_handoff import hand_off_turn
from .sse import SSE, sse_frame

BACKGROUND_COMPACT_SSE_EVENTS: dict[str, str] = {
    CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED: SSE.COMPACT_BACKGROUND_STARTED,
    CUSTOM_EVENT_COMPACT_APPLIED: SSE.COMPACT_APPLIED,
    CUSTOM_EVENT_COMPACT_DISCARDED: SSE.COMPACT_DISCARDED,
}


def cut_anchor(cut_message_id: str, run_iterations: dict[str, str]) -> dict[str, Any] | None:
    if cut_message_id.startswith(SEGMENT_MESSAGE_ID_PREFIX):
        seq = cut_message_id[len(SEGMENT_MESSAGE_ID_PREFIX) :]
        return {CUT_ANCHOR_SEQ: int(seq)} if seq.isdigit() else None
    if cut_message_id.startswith(MODEL_RUN_MESSAGE_ID_PREFIX):
        iteration_id = _run_iteration(cut_message_id[len(MODEL_RUN_MESSAGE_ID_PREFIX) :], run_iterations)
        return {CUT_ANCHOR_MODEL_ITERATION_ID: iteration_id} if iteration_id else None
    return None


def _run_iteration(run_ref: str, run_iterations: dict[str, str]) -> str | None:
    """流式路径的 id 是 ``<run_id>``；非流式路径 LangChain 写成 ``<run_id>-<generation 序号>``，去掉序号再查。"""
    if run_ref in run_iterations:
        return run_iterations[run_ref]
    run_id, _, generation = run_ref.rpartition(RUN_GENERATION_SEPARATOR)
    return run_iterations.get(run_id) if run_id and generation.isdigit() else None


def _discarded_fields(compaction_id: str, reason: CompactDiscardReason) -> dict[str, Any]:
    return {COMPACT_PAYLOAD_COMPACTION_ID: compaction_id, COMPACT_PAYLOAD_REASON: str(reason)}


def background_compact_frame(
    custom_name: str,
    payload: dict[str, Any],
    run_iterations: dict[str, str],
    *,
    namespace: str,
    stream_id: str | None,
    registry: BackgroundCompactRegistry = background_compact_registry,
) -> tuple[str, dict[str, Any]] | None:
    """后台压缩自定义事件 → ``(SSE 事件名, 字段)``；不是后台压缩事件返回 ``None``。

    启动帧翻不出锚点时作废任务，返回 ``compact_discarded`` 帧代替启动帧。没有 ``stream_id`` 时迭代 id 跨轮不唯一，
    只翻 ``seg:`` 锚点。
    """
    event = BACKGROUND_COMPACT_SSE_EVENTS.get(custom_name)
    if event is None:
        return None
    fields = {key: value for key, value in payload.items() if key != COMPACT_PAYLOAD_CUT_MESSAGE_ID}
    cut_message_id = payload.get(COMPACT_PAYLOAD_CUT_MESSAGE_ID)
    iterations = run_iterations if stream_id else {}
    anchor = cut_anchor(cut_message_id, iterations) if isinstance(cut_message_id, str) else None
    if anchor is not None:
        fields[COMPACT_PAYLOAD_CUT_ANCHOR] = anchor
    if custom_name == CUSTOM_EVENT_COMPACT_BACKGROUND_STARTED:
        compaction_id = str(payload.get(COMPACT_PAYLOAD_COMPACTION_ID) or "")
        if anchor is None:
            registry.abandon(namespace, compaction_id, CompactDiscardReason.ANCHOR_UNMAPPED)
            return SSE.COMPACT_DISCARDED, _discarded_fields(compaction_id, CompactDiscardReason.ANCHOR_UNMAPPED)
        registry.confirm_anchor(namespace, compaction_id, anchor)
    return event, fields


def turn_end_frames(
    namespace: str,
    owner: str | None,
    registry: BackgroundCompactRegistry = background_compact_registry,
) -> list[str]:
    """流收尾前调用：可轮后送达的任务移交，其余作废，返回待补发的 ``compact_discarded`` 帧。"""
    hand_off_turn(namespace, owner, registry)
    frames: list[str] = []
    for job in registry.end_turn(namespace, owner):
        reason = job.discard_reason or CompactDiscardReason.TURN_ENDED
        frames.append(sse_frame(SSE.COMPACT_DISCARDED, **_discarded_fields(job.snapshot.compaction_id, reason)))
    return frames


def end_background_turn(
    namespace: str,
    owner: str | None,
    registry: BackgroundCompactRegistry = background_compact_registry,
) -> None:
    """流已关闭（断连、生成器被关闭）时的兜底：移交或作废任务、清理登记表，不再发帧。"""
    hand_off_turn(namespace, owner, registry)
    registry.end_turn(namespace, owner)
