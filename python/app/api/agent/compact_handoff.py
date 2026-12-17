"""后台压缩的轮后送达（非阻断式上下文压缩设计 §5.2「轮后完成」）。

流结束时，这条流启动、前端已登记切点（锚点已确认）而还没换入的任务不再作废，而是移交到后台送达表
（``delegate_background``，``kind=compaction``）：

- 任务完成后把摘要载荷写进登记（``payload``），前端经 ``/workers/claim?kind=compaction`` 认领，校验切点与
  前缀指纹后写摘要段并落盘，再 ``settle(delivered=true)``；校验不过 ``settle(discard=true)``。不唤醒新一轮。
- 摘要失败、被取消或出错时撤回登记，什么都不送达；真实历史还在，下一轮到软线再启动。
- 附件按本条流最后一次节点入口的 state 生成（``note_latest``）：轮末之后没有新的 state。
- 用户在提示条上取消（``cancel_compaction``）：流内、轮后在跑、做完待认领三种都能停掉。
- 每个任务的去向（换入 / 送达 / 白做）记入 ``compact_audit``；结算处的去向由 ``settle_compaction_aware`` 记。
- 没有补发 head：下一轮的历史以摘要开头，``prepare_invocation`` 会开新周期、发完整 head（§4.7）。
"""

from __future__ import annotations

import asyncio
import logging
import time
from functools import partial
from typing import Any

from app.agent.context.background_compact import with_current_attachments, with_spliced_context_tokens
from app.agent.context.background_compact_constants import (
    COMPACT_PAYLOAD_COMPACTION_ID,
    COMPACT_PAYLOAD_CUT_ANCHOR,
    CompactDiscardReason,
)
from app.agent.context.compact import CompactResult, build_spliced_messages, compact_done_payload
from app.agent.context.compact_audit import (
    OUTCOME_DELIVERED,
    OUTCOME_WASTED,
    REASON_REJECTED,
    record_outcome,
)
from app.agent.context.compact_constants import COMPACT_PAYLOAD_TOKENS_BEFORE
from app.agent.context.compact_registry import BackgroundCompactRegistry, CompactJob, background_compact_registry
from app.agent.context.token_calibration import resolve_ratio
from app.agent.nodes.agent_node_cycle import compact_persistence_fields
from app.tools import delegate_background as bg

logger = logging.getLogger(__name__)

#: 送达表里压缩任务的名字（只用于日志与提示条分类，不展示给模型）。
COMPACTION_JOB_NAME = "compaction"
_DEFAULT_CACHE_EPOCH = 1


def hand_off_turn(
    namespace: str,
    owner: str | None,
    registry: BackgroundCompactRegistry = background_compact_registry,
) -> CompactJob | None:
    """流结束时调用：把这条流可轮后送达的任务移交送达表；没有时返回 ``None``。"""
    job = registry.hand_off(namespace, owner)
    if job is None:
        return None
    compaction_id = job.snapshot.compaction_id
    bg.register(
        bg.BackgroundJob(
            parent_thread_id=namespace,
            worker_id=compaction_id,
            name=COMPACTION_JOB_NAME,
            title="",
            stream_id=owner or "",
            kind=bg.KIND_COMPACTION,
        )
    )
    if job.task is None or job.task.done():
        _deliver(registry, job, job.task)
    else:
        job.task.add_done_callback(partial(_deliver, registry, job))
    return job


def cancel_compaction(
    namespace: str,
    compaction_id: str,
    registry: BackgroundCompactRegistry = background_compact_registry,
) -> bool:
    """用户在提示条上取消：流内任务作废、轮后任务取消，已完成待认领的结果撤回；都没有返回 ``False``。"""
    if registry.cancel_by_user(namespace, compaction_id):
        logger.info("Background compaction cancelled by user | ns=%s id=%s", namespace, compaction_id)
        return True
    # 只撤回做完、还没被认领的压缩结果；正在被前端写入的（租约内）不动，子代理等其它登记更不能借道撤回。
    now = time.time()
    ready = [job for job in _compaction_jobs(namespace) if job.key == compaction_id and job.pending(now)]
    if not ready or not bg.withdraw(namespace, compaction_id):
        return False
    _record_settled(namespace, ready, OUTCOME_WASTED, str(CompactDiscardReason.CANCELLED))
    return True


def settle_compaction_aware(thread_id: str, claim_id: str, delivered: bool, discard: bool) -> int:
    """``/workers/settle``：照常结算；其中的压缩结果按送达 / 拒收记去向（释放重送不记）。"""
    claimed = [
        job for job in _compaction_jobs(thread_id) if claim_id and job.claim_id == claim_id and not job.delivered
    ]
    settled = bg.settle_claim(thread_id, claim_id, delivered, discard)
    if settled and claimed and (delivered or discard):
        if discard:
            _record_settled(thread_id, claimed, OUTCOME_WASTED, REASON_REJECTED)
        else:
            _record_settled(thread_id, claimed, OUTCOME_DELIVERED, "")
    return settled


def _compaction_jobs(thread_id: str) -> list[bg.BackgroundJob]:
    return [job for job in bg.jobs_of(thread_id) if job.kind == bg.KIND_COMPACTION]


def _record_settled(thread_id: str, jobs: list[bg.BackgroundJob], outcome: str, reason: str) -> None:
    for job in jobs:
        tokens = int((job.payload or {}).get(COMPACT_PAYLOAD_TOKENS_BEFORE) or 0)
        record_outcome(thread_id, job.worker_id, outcome, reason=reason, tokens_before=tokens)


def _finished_result(job: CompactJob, task: asyncio.Task[CompactResult] | None) -> CompactResult | None:
    if job.result is not None:
        return job.result
    if task is None or task.cancelled():
        return None
    exc = task.exception()
    if exc is not None:
        logger.warning(
            "Post-turn compaction failed | ns=%s id=%s error=%s",
            job.namespace,
            job.snapshot.compaction_id,
            type(exc).__name__,
        )
        return None
    result = task.result()
    return None if result.failed else result


def _deliver(
    registry: BackgroundCompactRegistry,
    job: CompactJob,
    task: asyncio.Task[CompactResult] | None,
) -> None:
    registry.release(job)
    compaction_id = job.snapshot.compaction_id
    result = _finished_result(job, task)
    if result is None:
        bg.withdraw(job.namespace, compaction_id)
        cancelled = task is not None and task.cancelled()
        reason = CompactDiscardReason.CANCELLED if cancelled else CompactDiscardReason.FAILED
        record_outcome(job.namespace, compaction_id, OUTCOME_WASTED, reason=str(reason))
        return
    bg.finish(job.namespace, compaction_id, bg.STATUS_DONE, "", payload=post_turn_payload(job, result))
    logger.info("Post-turn compaction ready for delivery | ns=%s id=%s", job.namespace, compaction_id)


def post_turn_payload(job: CompactJob, result: CompactResult) -> dict[str, Any]:
    """与轮内 ``compact_applied`` 同形的载荷：切点用流当时翻好的 ``cut_anchor``；不带保留条数（尾部还在长）。

    前后 token 按本条流最后一次节点入口的历史与整段用量算（轮末最后一次模型回复不在其中，略偏小）。

    轮已结束、不补发 head（下一轮自己发新的），但激活技能名单要随摘要存下（方案甲，设计 §4.6）。
    """
    state = job.latest_state or {}
    # 与轮内换入同一校准比例：轮末的 state 记录优先，其次跨轮种子。
    ratio = resolve_ratio(state, job.snapshot.model_id, job.namespace)
    current = with_current_attachments(result, state, job.skill_registry, ratio)
    if job.latest_messages is not None and len(job.latest_messages) > job.snapshot.cut:
        # 与轮内换入同口径：整段上下文 = 固定开销 + 摘要与附件 + 轮末仍在的尾部。
        latest = job.latest_messages
        spliced = build_spliced_messages(current, latest[job.snapshot.cut :])
        current = with_spliced_context_tokens(current, latest, spliced, job.latest_tokens, ratio)
    epoch = int(state.get("cache_epoch") or _DEFAULT_CACHE_EPOCH)
    return {
        **compact_done_payload(current, cache_epoch=epoch),
        COMPACT_PAYLOAD_COMPACTION_ID: job.snapshot.compaction_id,
        COMPACT_PAYLOAD_CUT_ANCHOR: job.cut_anchor,
        **compact_persistence_fields(state, None),
    }
