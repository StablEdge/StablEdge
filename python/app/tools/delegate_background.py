"""后台子代理登记：派出即返回，主 agent 继续干活，结论稍后送达。

``subagent_tool`` 不等结果时，子代理跑在这里登记的后台 task 里，生命周期独立于派它的那一轮：

- 派它的那一轮还开着时，过程事件照常走那一轮的流（``via_stream``）；那一轮一结束，事件就
  只进本地缓冲，由前端按游标拉取（``poll``），接回原来的子代理卡片与子线程。
- 做完的结论只送达一次：主 agent 还在某一轮里干活时，在它下一步思考前送进去（``take_finished``）；
  已经没有轮次在跑时，由前端或渠道回路认领（``claim_finished``）后唤醒一轮。认领只是租约：对方把唤醒
  消息落库后才确认送达（``settle_claim``），发不出去就释放；超时没有确认的也回到待送达，结论不会因为
  认领后发送失败而丢掉。
- 应用退出时后台子代理随进程结束，不落库。
- 压缩任务（``KIND_COMPACTION``）的结果由前端用来改写历史、不送进对话：轮内不被 ``take_finished`` 取走，
  缺省的认领也不含它，前端按 kind 单独认领；校验不过时结算为作废（非阻断式上下文压缩设计 §5.2）。
"""

from __future__ import annotations

import asyncio
import contextlib
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from app.api.agent import cancel_state
from app.ipc.generated_constants import (
    WORKER_KIND_CI,
    WORKER_KIND_COMPACTION,
    WORKER_KIND_QUESTION,
    WORKER_KIND_SUBAGENT,
    WORKER_KIND_TERMINAL,
)
from app.runtime.context import current_stream_id
from app.tools.delegate_constants import (
    SUBAGENT_BACKGROUND_CLAIM_LEASE_SECONDS,
    SUBAGENT_BACKGROUND_EVENT_LIMIT,
    SUBAGENT_BACKGROUND_KEEP_SECONDS,
    SUBAGENT_BACKGROUND_POLL_MAX_MS,
)

STATUS_RUNNING = "running"
STATUS_DONE = "done"
STATUS_ERROR = "error"
STATUS_CANCELLED = "cancelled"
#: 终端后台等待到了安全上限仍未满足条件（命令还在跑）。
STATUS_TIMEOUT = "timeout"

KIND_SUBAGENT = WORKER_KIND_SUBAGENT
#: 终端后台等待（``terminal`` 的 ``wait`` 带 ``background=true``），见 ``terminal_background``。
KIND_TERMINAL = WORKER_KIND_TERMINAL
#: 后台子代理用 ``ask_main`` 向主 Agent 提的问题：登记即待送达，和结论走同一套轮内送达 / 租约唤醒。
KIND_QUESTION = WORKER_KIND_QUESTION
#: CI/CD 运行后台等待（``cicd`` 的 ``wait``），见 ``cicd_background``；``shell_id`` 存运行 ID。
KIND_CI = WORKER_KIND_CI
#: 轮末移交过来的后台压缩：结果在 ``payload``，由前端认领后写摘要段，不唤醒新一轮。
KIND_COMPACTION = WORKER_KIND_COMPACTION
#: 结果不送进对话、由前端按 kind 单独认领的 kind。
RUNTIME_KINDS: frozenset[str] = frozenset({KIND_COMPACTION})


@dataclass
class BackgroundJob:
    parent_thread_id: str
    worker_id: str
    name: str
    title: str
    stream_id: str
    kind: str = KIND_SUBAGENT
    shell_id: str = ""
    #: 登记键；缺省用 worker_id。提问与提问者的 run 同属一个 worker，另给键。
    job_id: str = ""
    #: 用户在子代理标签页里续聊的 run：做完不唤醒主 Agent（方案 §2.3）。
    silent: bool = False
    #: 排队派发（#26）在等什么；等后台名额的不占名额。
    waiting_for: str = ""
    holds_slot: bool = True
    started_at: float = field(default_factory=time.time)
    status: str = STATUS_RUNNING
    answer: str = ""
    finished_at: float | None = None
    delivered: bool = False
    claim_id: str = ""
    claimed_at: float = 0.0
    task: asyncio.Task | None = None
    #: 提问被哪一轮取走（轮内送达）。那一轮没 reply 就结束（中止、报错、直接收尾）而提问还在等时，
    #: 它重新算待送达、唤醒下一轮；只重发一次。已回答或超时的提问会被撤回，不在表里。
    taken_by: str = ""
    redelivered: bool = False
    #: ``RUNTIME_KINDS`` 的结构化结果（如压缩的摘要载荷），认领时原样交给前端。
    payload: dict[str, Any] | None = None

    @property
    def runtime(self) -> bool:
        return self.kind in RUNTIME_KINDS

    @property
    def key(self) -> str:
        return self.job_id or self.worker_id

    def _reopen_dropped_question(self) -> None:
        if self.kind == KIND_QUESTION and self.delivered and self.taken_by and not stream_alive(self.taken_by):
            self.delivered, self.taken_by, self.redelivered = False, "", True

    def pending(self, now: float) -> bool:
        """做完了、没送达，也没有仍在租约内的认领。"""
        self._reopen_dropped_question()
        if self.status == STATUS_RUNNING or self.delivered:
            return False
        return not self.claim_id or now - self.claimed_at >= SUBAGENT_BACKGROUND_CLAIM_LEASE_SECONDS


@dataclass
class _ThreadJobs:
    jobs: dict[str, BackgroundJob] = field(default_factory=dict)
    events: list[dict[str, Any]] = field(default_factory=list)
    seq: int = 0
    wake: asyncio.Event = field(default_factory=asyncio.Event)

    def pulse(self) -> None:
        self.wake.set()
        self.wake = asyncio.Event()


_threads: dict[str, _ThreadJobs] = {}


def _bucket(parent_thread_id: str) -> _ThreadJobs:
    return _threads.get(parent_thread_id) or _threads.setdefault(parent_thread_id, _ThreadJobs())


def jobs_of(parent_thread_id: str) -> list[BackgroundJob]:
    bucket = _threads.get(parent_thread_id)
    return list(bucket.jobs.values()) if bucket else []


def stream_alive(stream_id: str) -> bool:
    """派出子代理的那一轮还在跑：取消登记表里还有它，且没被要求中止。"""
    event = cancel_state._stream_cancel_events.get(stream_id) if stream_id else None
    return event is not None and not event.is_set()


def running_count(parent_thread_id: str, kind: str = KIND_SUBAGENT) -> int:
    return sum(job.holds_slot for job in jobs_of(parent_thread_id) if job.status == STATUS_RUNNING and job.kind == kind)


def watching_shell(parent_thread_id: str, shell_id: str) -> bool:
    return watching(parent_thread_id, KIND_TERMINAL, shell_id)


def watching(parent_thread_id: str, kind: str, target: str) -> bool:
    """这个对话里是否已有对同一目标（终端 shell_id / CI 运行 ID）的后台等待在跑。"""
    bucket = _threads.get(parent_thread_id)
    return bool(bucket) and any(
        job.status == STATUS_RUNNING and job.kind == kind and job.shell_id == target for job in bucket.jobs.values()
    )


def register(job: BackgroundJob) -> None:
    bucket = _bucket(job.parent_thread_id)
    bucket.jobs[job.key] = job
    # 正在长轮询的前端立刻拿到新名单，否则新任务要等这一轮超时才上提示条。
    bucket.pulse()


def record_event(parent_thread_id: str, event_type: str, payload: dict[str, Any]) -> None:
    """缓冲一条派出那一轮已结束后才产生的事件；超出上限丢最早的（前端按游标续读）。"""
    bucket = _bucket(parent_thread_id)
    bucket.seq += 1
    bucket.events.append({**payload, "type": event_type, "bg_seq": bucket.seq})
    overflow = len(bucket.events) - SUBAGENT_BACKGROUND_EVENT_LIMIT
    if overflow > 0:
        del bucket.events[:overflow]
    bucket.pulse()


def finish(
    parent_thread_id: str, worker_id: str, status: str, answer: str, payload: dict[str, Any] | None = None
) -> None:
    bucket = _threads.get(parent_thread_id)
    job = bucket.jobs.get(worker_id) if bucket else None
    if bucket is None or job is None:
        return
    job.status = status
    job.answer = answer
    job.payload = payload
    job.finished_at = time.time()
    job.delivered = job.silent
    bucket.pulse()


def withdraw(parent_thread_id: str, job_id: str) -> bool:
    """撤回一份还没送达的登记（如已被回答或已超时的提问）；迟到的结算不再影响它。

    提问即使已在轮内送达也撤回：它已经不在等了，不能再被重发。
    """
    bucket = _threads.get(parent_thread_id)
    job = bucket.jobs.get(job_id) if bucket else None
    if bucket is None or job is None or (job.delivered and job.kind != KIND_QUESTION):
        return False
    bucket.jobs.pop(job_id, None)
    bucket.pulse()
    _prune(parent_thread_id)
    return True


def _summary(job: BackgroundJob) -> dict[str, Any]:
    return {
        "worker_id": job.worker_id,
        "kind": job.kind,
        "shell_id": job.shell_id,
        "name": job.name,
        "title": job.title,
        "status": job.status,
        "started_at_ms": int(job.started_at * 1000),
        "waiting_for": job.waiting_for,
    }


def _result(job: BackgroundJob) -> dict[str, Any]:
    elapsed = (job.finished_at or time.time()) - job.started_at
    result = {
        **_summary(job),
        "answer": job.answer,
        "elapsed_ms": int(elapsed * 1000),
    }
    if job.payload is not None:
        result["payload"] = job.payload
    return result


def _prune(parent_thread_id: str) -> None:
    bucket = _threads.get(parent_thread_id)
    if bucket is None:
        return
    cutoff = time.time() - SUBAGENT_BACKGROUND_KEEP_SECONDS
    for worker_id, job in list(bucket.jobs.items()):
        if job.delivered and (job.finished_at or 0) < cutoff:
            bucket.jobs.pop(worker_id, None)
    if not bucket.jobs:
        _threads.pop(parent_thread_id, None)


def take_finished(parent_thread_id: str) -> list[dict[str, Any]]:
    """取走做完但还没送达的结论；每份只会被取走一次。压缩结果不送进对话，不在这里取。"""
    bucket = _threads.get(parent_thread_id)
    if bucket is None:
        return []
    now = time.time()
    taken = []
    for job in bucket.jobs.values():
        if not job.runtime and job.pending(now):
            job.delivered = True
            job.claim_id = ""
            if job.kind == KIND_QUESTION and not job.redelivered:
                job.taken_by = current_stream_id.get() or ""
            taken.append(_result(job))
    _prune(parent_thread_id)
    return taken


def _claimable(job: BackgroundJob, kind: str | None) -> bool:
    """缺省只认领会唤醒新一轮的结论；给了 kind 只认领该 kind。"""
    return job.kind == kind if kind else not job.runtime


def claim_finished(parent_thread_id: str, kind: str | None = None) -> tuple[str, list[dict[str, Any]]]:
    """认领做完但还没送达的结论，返回 (认领号, 结论)；没有可认领的时认领号为空。"""
    bucket = _threads.get(parent_thread_id)
    if bucket is None:
        return "", []
    now = time.time()
    jobs = [job for job in bucket.jobs.values() if _claimable(job, kind) and job.pending(now)]
    if not jobs:
        return "", []
    claim_id = uuid.uuid4().hex
    for job in jobs:
        job.claim_id = claim_id
        job.claimed_at = now
    return claim_id, [_result(job) for job in jobs]


def settle_claim(parent_thread_id: str, claim_id: str, delivered: bool, discard: bool = False) -> int:
    """确认一次认领已送达，或释放它让结论回到待送达；返回生效的结论数。

    ``discard`` 作废：结果不再送达（前端校验不过的压缩结果），而不是释放重送。
    认领超时后又被重新认领、或已在轮内送达的结论不再属于这个认领号，迟到的确认不会改到它们。
    """
    bucket = _threads.get(parent_thread_id)
    if bucket is None or not claim_id:
        return 0
    jobs = [job for job in bucket.jobs.values() if job.claim_id == claim_id and not job.delivered]
    delivered = delivered or discard
    for job in jobs:
        job.claim_id = ""
        job.delivered = delivered
    if jobs and not delivered:
        bucket.pulse()
    _prune(parent_thread_id)
    return len(jobs)


def has_undelivered(parent_thread_id: str) -> bool:
    bucket = _threads.get(parent_thread_id)
    now = time.time()
    return bool(bucket) and any(not job.runtime and job.pending(now) for job in bucket.jobs.values())


def has_open_kind(parent_thread_id: str, kind: str) -> bool:
    """该 kind 的任务还在跑或做完未送达（含已认领、未结算）。"""
    bucket = _threads.get(parent_thread_id)
    return bool(bucket) and any(job.kind == kind and not job.delivered for job in bucket.jobs.values())


def snapshot(parent_thread_id: str, cursor: int) -> dict[str, Any]:
    bucket = _threads.get(parent_thread_id)
    if bucket is None:
        return {"events": [], "cursor": cursor, "running": [], "undelivered": 0, "compactions": 0}
    events = [event for event in bucket.events if event["bg_seq"] > cursor]
    now = time.time()
    pending = [job for job in bucket.jobs.values() if job.pending(now)]
    return {
        "events": events,
        "cursor": bucket.seq,
        "running": [_summary(job) for job in bucket.jobs.values() if job.status == STATUS_RUNNING],
        # 会唤醒新一轮的结论数（渠道回路与前端据此认领唤醒）；压缩结果另计，由前端按 kind 认领。
        "undelivered": sum(1 for job in pending if not job.runtime),
        "compactions": sum(1 for job in pending if job.kind == KIND_COMPACTION),
    }


async def poll(parent_thread_id: str, cursor: int, wait_ms: int) -> dict[str, Any]:
    """长轮询：有新事件或状态变化立即返回，否则最多等 ``wait_ms``。"""
    bucket = _threads.get(parent_thread_id)
    current = snapshot(parent_thread_id, cursor)
    if (
        bucket is None
        or current["events"]
        or current["undelivered"]
        or current["compactions"]
        or not current["running"]
    ):
        return current
    timeout = max(0, min(wait_ms, SUBAGENT_BACKGROUND_POLL_MAX_MS)) / 1000
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(bucket.wake.wait(), timeout)
    return snapshot(parent_thread_id, cursor)


def reset_for_tests() -> None:
    _threads.clear()
