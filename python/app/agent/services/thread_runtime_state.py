"""按 thread_id 查询本进程运行态：主轮、子代理、后台等待、等用户作答（需求 §四十七）。

只读、同步、不加锁：各登记表都在事件循环线程里改，这里读之前先拷一份快照再遍历，
不 await，不会让出事件循环，也不会和登记方抢锁。

- ``turn_running``：主流登记（``cancel_state.thread_stream_registered``），覆盖渠道无头轮。
- ``subagents``：``delegate_cancel.running_workers`` 与后台 ``KIND_SUBAGENT`` 运行中登记按 worker_id
  取并集。前者也收着终端 / CI 后台等待的 task（同一个 worker_id），先剔掉；后者补上子图 task
  还没起（沙箱准备）或已结束、结论还在收尾的窗口。``sleep`` 定时唤醒同样经 ``register_subagent_task`` 登记，也剔掉。
- ``terminals`` / ``ci_waits``：后台等待登记（``KIND_TERMINAL`` / ``KIND_CI``），常驻 shell 不算。
- ``waiting_user``：提问卡与确认卡都按卡片显示的对话归属；子代理的卡显示在父对话里，计入父对话。

每一项的明细（摘要、开始时间）见 ``thread_waiting_on``，同一来源、同一口径。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from app.agent.services.thread_runtime_constants import (
    FIELD_APPROVAL,
    FIELD_ASK_USER,
    FIELD_CI_WAITS,
    FIELD_SUBAGENTS,
    FIELD_TERMINALS,
    FIELD_TURN_RUNNING,
    FIELD_WAITING_USER,
)
from app.agent.services.tool_permissions import permission_manager
from app.api.agent.cancel_state import thread_stream_registered
from app.tools import delegate_background as bg
from app.tools.ask_user_pending import pending_questions
from app.tools.delegate_cancel import running_workers
from app.tools.sleep_constants import SLEEP_JOB_KIND

#: 也经 ``register_subagent_task`` 登记 task、但不是子代理的后台等待 kind。
NON_SUBAGENT_TASK_KINDS: frozenset[str] = frozenset({bg.KIND_TERMINAL, bg.KIND_CI, SLEEP_JOB_KIND})


@dataclass(frozen=True)
class WaitingUser:
    """等用户处理的卡片数。"""

    ask_user: int = 0
    approval: int = 0

    @property
    def total(self) -> int:
        return self.ask_user + self.approval


@dataclass(frozen=True)
class ThreadRuntimeSnapshot:
    """某个对话此刻在本进程里的运行态。"""

    turn_running: bool = False
    subagents: int = 0
    terminals: int = 0
    ci_waits: int = 0
    waiting_user: WaitingUser = field(default_factory=WaitingUser)

    def to_dict(self) -> dict[str, Any]:
        return {
            FIELD_TURN_RUNNING: self.turn_running,
            FIELD_SUBAGENTS: self.subagents,
            FIELD_TERMINALS: self.terminals,
            FIELD_CI_WAITS: self.ci_waits,
            FIELD_WAITING_USER: {
                FIELD_ASK_USER: self.waiting_user.ask_user,
                FIELD_APPROVAL: self.waiting_user.approval,
            },
        }


def _running_jobs(thread_id: str) -> list[bg.BackgroundJob]:
    return [job for job in bg.jobs_of(thread_id) if job.status == bg.STATUS_RUNNING]


def _subagent_count(thread_id: str, jobs: list[bg.BackgroundJob]) -> int:
    waits = {job.worker_id for job in jobs if job.kind in NON_SUBAGENT_TASK_KINDS}
    background = {job.worker_id for job in jobs if job.kind == bg.KIND_SUBAGENT}
    live = set(running_workers(thread_id)) - waits
    return len(live | background)


def thread_runtime_snapshot(thread_id: str) -> ThreadRuntimeSnapshot:
    """纯查询：读本进程各登记表，返回该对话的运行态；不改任何状态。"""
    jobs = _running_jobs(thread_id)
    return ThreadRuntimeSnapshot(
        turn_running=thread_stream_registered(thread_id),
        subagents=_subagent_count(thread_id, jobs),
        terminals=sum(1 for job in jobs if job.kind == bg.KIND_TERMINAL),
        ci_waits=sum(1 for job in jobs if job.kind == bg.KIND_CI),
        waiting_user=WaitingUser(
            ask_user=pending_questions(thread_id),
            approval=permission_manager.pending_count(thread_id),
        ),
    )
