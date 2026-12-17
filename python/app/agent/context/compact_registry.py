"""后台压缩任务登记表（非阻断式上下文压缩设计 §4.4 / §5.2）。

按会话 namespace 登记，同一 namespace 同时最多一个任务；失败次数也按 namespace 计，两个会话互不影响。

两端一致的约束：

- 只有前端已能定位切点的任务才可换入：流翻译出 ``cut_anchor`` 后 ``confirm_anchor``，翻译失败
  ``abandon``；未确认的就绪任务节点入口不取，到硬线按未就绪处理。
- 任务属于启动它的那条流（``owner`` = stream id）。流结束时锚点已确认、尚未失败的任务由 ``hand_off``
  移出登记表，结果经 worker 通道轮后送达（见 ``api/agent/compact_handoff``）；其余由 ``end_turn`` 作废。
- 失败熔断按轮计（与 state ``compact_failure_count`` 同口径）：``end_turn`` 清零，并释放该会话的全部登记；
  换入后同一条流可以再启动新任务，但要等历史在换入之后又有新增（``mark_spliced`` / ``restart_blocked``）：
  长单轮里靠后台换入一次次兜住，又不会在换入后的同一个入口立刻再付一次摘要费。用户在提示条上取消后，本条流
  不再自动启动（``cancel_by_user``）。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from functools import partial
from typing import Any

from app.agent.context.background_compact_constants import (
    NON_FAILURE_DISCARD_REASONS,
    CompactDiscardReason,
    CompactJobStatus,
)
from app.agent.context.compact import CompactResult
from app.agent.context.compact_audit import OUTCOME_APPLIED, OUTCOME_WASTED, record_outcome
from app.agent.context.compact_cut import CompactSnapshot
from app.agent.llm_retry import LLMRetryExhausted, classify_llm_error
from app.primitives.messages import BaseMessage
from app.runtime.detached_context import spawn_detached

logger = logging.getLogger(__name__)

_TASK_NAME_PREFIX = "background-compact:"
SummaryRunner = Callable[[], Awaitable[CompactResult]]


@dataclass
class CompactJob:
    namespace: str
    snapshot: CompactSnapshot
    status: CompactJobStatus = CompactJobStatus.RUNNING
    result: CompactResult | None = None
    discard_reason: CompactDiscardReason | None = None
    #: 启动它的流（stream id）；流结束时只作废自己的任务，不误伤同会话下一轮新起的任务。
    owner: str | None = None
    #: 流已把切点翻译成前端锚点并发出 ``compact_background_started``；未确认的结果不换入。
    anchor_confirmed: bool = False
    #: 流翻译出的前端切点；轮后送达时原样带给前端。
    cut_anchor: dict[str, Any] | None = None
    #: 本条流最近一次节点入口的 state 与技能注册表：轮后送达按它生成附件。
    latest_state: dict[str, Any] | None = field(default=None, repr=False)
    skill_registry: Any = field(default=None, repr=False)
    #: 同一次节点入口的历史与整段用量：轮后送达据此算压缩前后的 token（与轮内换入同口径）。
    latest_messages: list[BaseMessage] | None = field(default=None, repr=False)
    latest_tokens: int | None = None
    task: asyncio.Task[CompactResult] | None = field(default=None, repr=False)


def is_transient_failure(exc: BaseException) -> bool:
    """限流、超时、断连这类瞬时错误：后台任务放弃本次，不计失败。"""
    return isinstance(exc, LLMRetryExhausted) or classify_llm_error(exc)


class BackgroundCompactRegistry:
    """会话 namespace → 在途 / 已就绪的压缩任务。只在 sidecar 事件循环线程里访问。"""

    def __init__(self) -> None:
        self._jobs: dict[str, CompactJob] = {}
        self._discarded: dict[str, CompactJob] = {}
        self._failures: dict[str, int] = {}
        #: namespace → (本轮最近一次换入的流 owner, 换入后的消息条数)；历史长过它才再启动新任务。
        self._spliced_by: dict[str, tuple[str | None, int]] = {}
        #: namespace → 用户取消过后台整理的流（owner）；本条流不再自动启动。
        self._suppressed_by: dict[str, str | None] = {}
        #: 已移交轮后送达、仍在跑的任务（compaction_id → 任务）；只为退出时能取消。
        self._handed_off: dict[str, CompactJob] = {}

    def get(self, namespace: str) -> CompactJob | None:
        return self._jobs.get(namespace)

    def failure_count(self, namespace: str) -> int:
        return self._failures.get(namespace, 0)

    def start(
        self,
        namespace: str,
        snapshot: CompactSnapshot,
        runner: SummaryRunner,
        *,
        owner: str | None = None,
    ) -> CompactJob | None:
        """登记并在后台启动任务，立即返回；该会话已有任务、或本条流里用户取消过时返回 ``None``。"""
        if namespace in self._jobs or self.suppressed_this_turn(namespace, owner):
            return None
        job = CompactJob(namespace=namespace, snapshot=snapshot, owner=owner)
        self._jobs[namespace] = job
        # 业务 contextvar（thread / conversation id、cache affinity）随之带入；本轮回调不带，轮后送达时摘要的流式 token 不堆进已关的流。
        job.task = spawn_detached(runner(), name=f"{_TASK_NAME_PREFIX}{snapshot.compaction_id}")
        job.task.add_done_callback(partial(self._on_done, job))
        logger.info(
            "Background compaction started | ns=%s id=%s cut=%d", namespace, snapshot.compaction_id, snapshot.cut
        )
        return job

    def mark_spliced(self, job: CompactJob, messages_after: int = 0) -> None:
        """任务结果已换入，换入后的历史有 ``messages_after`` 条：本条流要等历史长过它才再启动新任务。"""
        self._spliced_by[job.namespace] = (job.owner, max(0, int(messages_after)))
        tokens = job.result.tokens_before if job.result is not None else 0
        record_outcome(job.namespace, job.snapshot.compaction_id, OUTCOME_APPLIED, tokens_before=tokens)

    def spliced_this_turn(self, namespace: str, owner: str | None) -> bool:
        spliced = self._spliced_by.get(namespace)
        return spliced is not None and spliced[0] == owner

    def suppressed_this_turn(self, namespace: str, owner: str | None) -> bool:
        return namespace in self._suppressed_by and self._suppressed_by[namespace] == owner

    def restart_blocked(self, namespace: str, owner: str | None, message_count: int) -> bool:
        """本条流此刻不该自动启动：用户取消过，或历史仍是换入那一刻的条数（换入后又同步压缩会变短，故比相等）。"""
        if self.suppressed_this_turn(namespace, owner):
            return True
        return self.spliced_this_turn(namespace, owner) and message_count == self._spliced_by[namespace][1]

    def confirm_anchor(self, namespace: str, compaction_id: str, anchor: dict[str, Any] | None = None) -> bool:
        """流已把切点翻成前端锚点；只有确认过的任务才可换入、轮后送达。"""
        job = self._current(namespace, compaction_id)
        if job is None:
            return False
        job.anchor_confirmed = True
        job.cut_anchor = anchor
        return True

    def note_latest(
        self,
        namespace: str,
        state: dict[str, Any],
        skill_registry: Any,
        *,
        messages: Sequence[BaseMessage] | None = None,
        tokens: int | None = None,
    ) -> None:
        """节点入口记下当前 state（与历史、用量）：任务轮后才完成时，附件与前后 token 按本轮最后的入口生成。"""
        job = self._jobs.get(namespace)
        if job is not None:
            job.latest_state = dict(state)
            job.skill_registry = skill_registry
            if messages is not None:
                job.latest_messages, job.latest_tokens = list(messages), tokens

    def hand_off(self, namespace: str, owner: str | None) -> CompactJob | None:
        """流结束：这条流启动、锚点已确认、在跑或已就绪的任务移出登记表交给轮后送达，不再作废。

        移出后节点入口不再取它（下一轮的历史由前端重建，切点不再对应），同一会话可以再启动新任务。
        """
        job = self._jobs.get(namespace)
        if job is None or job.owner != owner or not job.anchor_confirmed:
            return None
        self._settle(job)
        if job.status not in (CompactJobStatus.RUNNING, CompactJobStatus.READY):
            return None
        self._jobs.pop(namespace, None)
        if job.status is CompactJobStatus.RUNNING:
            self._handed_off[job.snapshot.compaction_id] = job
        logger.info(
            "Background compaction handed off for post-turn delivery | ns=%s id=%s",
            namespace,
            job.snapshot.compaction_id,
        )
        return job

    def release(self, job: CompactJob) -> None:
        """轮后任务已结束（交付或失败）。"""
        self._handed_off.pop(job.snapshot.compaction_id, None)

    def abandon(self, namespace: str, compaction_id: str, reason: CompactDiscardReason) -> CompactJob | None:
        """作废指定任务且不留待补发记录：调用方自己负责通知前端。"""
        job = self._current(namespace, compaction_id)
        if job is None:
            return None
        self.cancel(namespace, reason)
        self._discarded.pop(namespace, None)
        return job

    def end_turn(self, namespace: str, owner: str | None) -> list[CompactJob]:
        """流结束：作废这条流启动的任务，取走它尚未补发的丢弃记录；返回需要补发 ``compact_discarded`` 的任务。

        失败次数与「本轮已换入」随轮清零：下一轮重新给后台压缩机会，会话不再打开时也不留登记。
        """
        self._failures.pop(namespace, None)
        if self.spliced_this_turn(namespace, owner):
            self._spliced_by.pop(namespace, None)
        if self.suppressed_this_turn(namespace, owner):
            self._suppressed_by.pop(namespace, None)
        ended: list[CompactJob] = []
        pending = self._discarded.get(namespace)
        if pending is not None and pending.owner == owner:
            ended.append(self._discarded.pop(namespace))
        job = self._jobs.get(namespace)
        if job is not None and job.owner == owner:
            self.cancel(namespace, CompactDiscardReason.TURN_ENDED)
            self._discarded.pop(namespace, None)
            ended.append(job)
        return ended

    async def aclose(self) -> None:
        """sidecar 退出：取消全部在途任务、等它们收尾并清空登记，不留 "Task was destroyed but it is pending"。"""
        tasks = [job.task for job in self._jobs.values() if job.task is not None]
        for namespace in list(self._jobs):
            self.cancel(namespace, CompactDiscardReason.CANCELLED)
        for job in self._handed_off.values():
            if job.task is not None:
                job.task.cancel()
                tasks.append(job.task)
        self._handed_off.clear()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._discarded.clear()
        self._failures.clear()
        self._spliced_by.clear()
        self._suppressed_by.clear()

    def take_ready(self, namespace: str) -> CompactJob | None:
        """取走已就绪且锚点已确认的任务；在途、未确认、不存在或已丢弃返回 ``None``。"""
        job = self._jobs.get(namespace)
        if job is None:
            return None
        self._settle(job)
        if job.status is not CompactJobStatus.READY or not job.anchor_confirmed:
            return None
        self._jobs.pop(namespace, None)
        return job

    async def wait(self, namespace: str, timeout: float) -> CompactJob | None:
        """硬线处有限等待在途任务；等到就绪即取走返回，超时或失败返回 ``None``（任务不取消）。"""
        job = self._jobs.get(namespace)
        if job is None:
            return None
        if job.task is not None and not job.task.done():
            await asyncio.wait({job.task}, timeout=timeout)
        return self.take_ready(namespace)

    def cancel(
        self,
        namespace: str,
        reason: CompactDiscardReason = CompactDiscardReason.CANCELLED,
    ) -> CompactJob | None:
        """取消该会话的任务（切换模型、删除会话、用户在提示条上取消、轮末作废）。"""
        job = self._jobs.get(namespace)
        if job is None:
            return None
        if job.task is not None and not job.task.done():
            job.task.cancel()
        elif job.task is not None and not job.task.cancelled():
            # 已完成但回调还没执行：先取走异常，避免 "Task exception was never retrieved"。
            job.task.exception()
        self.discard(job, reason)
        return job

    def cancel_by_user(self, namespace: str, compaction_id: str) -> bool:
        """用户在提示条上取消；找不到该任务（已换入、已送达或从未存在）返回 ``False``。

        流内在途 / 就绪的任务作废，且本条流不再自动重启（``suppressed_this_turn``，``end_turn`` 清除）；
        已移交轮后送达、仍在跑的任务直接取消，由送达回调撤回登记。
        """
        job = self._current(namespace, compaction_id)
        if job is not None:
            self.cancel(namespace, CompactDiscardReason.CANCELLED)
            self._suppressed_by[namespace] = job.owner
            return True
        handed = self._handed_off.get(compaction_id)
        if handed is None or handed.namespace != namespace or handed.task is None:
            return False
        handed.task.cancel()
        return True

    def discard(self, job: CompactJob, reason: CompactDiscardReason) -> None:
        """丢弃任务结果；校验失败、取消、轮末与瞬时错误不计入失败次数。"""
        if self._jobs.get(job.namespace) is job:
            self._jobs.pop(job.namespace, None)
        tokens = job.result.tokens_before if job.result is not None else 0
        job.status = CompactJobStatus.DISCARDED
        job.discard_reason = reason
        job.result = None
        record_outcome(
            job.namespace, job.snapshot.compaction_id, OUTCOME_WASTED, reason=str(reason), tokens_before=tokens
        )
        self._discarded[job.namespace] = job
        if reason not in NON_FAILURE_DISCARD_REASONS:
            self._failures[job.namespace] = self._failures.get(job.namespace, 0) + 1
        logger.info(
            "Background compaction discarded | ns=%s id=%s reason=%s failures=%d",
            job.namespace,
            job.snapshot.compaction_id,
            reason,
            self.failure_count(job.namespace),
        )

    def take_discarded(self, namespace: str) -> CompactJob | None:
        """取走最近一次被丢弃的任务，供节点补发 ``compact_discarded``。"""
        return self._discarded.pop(namespace, None)

    def _current(self, namespace: str, compaction_id: str) -> CompactJob | None:
        job = self._jobs.get(namespace)
        if job is None or not compaction_id or job.snapshot.compaction_id != compaction_id:
            return None
        return job

    def _settle(self, job: CompactJob) -> None:
        if job.task is not None and job.task.done():
            self._on_done(job, job.task)

    def _on_done(self, job: CompactJob, task: asyncio.Task[CompactResult]) -> None:
        # 先取走异常：任务已被取消 / 丢弃（下面直接返回）时也要取，否则 GC 报 "Task exception was never retrieved"。
        exc = None if task.cancelled() else task.exception()
        if job.status is not CompactJobStatus.RUNNING or self._jobs.get(job.namespace) is not job:
            return
        if task.cancelled():
            self.discard(job, CompactDiscardReason.CANCELLED)
            return
        if exc is not None:
            transient = is_transient_failure(exc)
            logger.warning(
                "Background compaction failed | ns=%s id=%s transient=%s error=%s",
                job.namespace,
                job.snapshot.compaction_id,
                transient,
                type(exc).__name__,
                # 瞬时错误只记类型；非瞬时失败带堆栈，线上才查得到原因。
                exc_info=None if transient else exc,
            )
            self.discard(job, CompactDiscardReason.TRANSIENT if transient else CompactDiscardReason.FAILED)
            return
        result = task.result()
        if result.failed:
            self.discard(job, CompactDiscardReason.FAILED)
            return
        job.result = result
        job.status = CompactJobStatus.READY
        self._failures.pop(job.namespace, None)


background_compact_registry = BackgroundCompactRegistry()
