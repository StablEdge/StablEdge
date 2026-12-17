"""负责人这一轮里在后台干活的成员，以及交给负责人的事件。

``team_member`` 派出即返回，成员在独立的 ``asyncio.Task`` 里跑；交回、提问、失败与用户的中途发言
都作为事件放进这一轮的队列，由 ``team_wait`` 取走。成员不会比负责人这一轮活得久：
watcher 发现这一轮的流已经结束（正常结束或被中止），就取消还在跑的成员，并把卡片记为中断。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from dataclasses import dataclass, field
from typing import Any

from app.agent.team.constants import EVENT_USER_MESSAGE, RUN_WATCH_INTERVAL_SECONDS
from app.agent.team.task_client import record_quietly
from app.api.agent import cancel_state
from app.runtime.context import current_stream_id

logger = logging.getLogger(__name__)


@dataclass
class Consult:
    """同事问正在忙的成员的一个问题；``answer`` 为 None 表示他没回答就结束了手上的活。"""

    id: str
    asker_id: str
    asker_name: str
    question: str
    answer: asyncio.Future = field(default_factory=lambda: asyncio.get_running_loop().create_future())
    shown: bool = False


@dataclass
class MemberJob:
    member_id: str
    name: str
    task_id: str
    worker_id: str
    #: 负责人的补充要求，成员下一次工具调用返回时取走。
    inbox: list[str] = field(default_factory=list)
    #: 成员当前在做的一步，``team_wait`` 超时时报给负责人。
    doing: str = ""
    task: asyncio.Task | None = None
    #: 同事问他、还没回答的问题；他下一次工具调用返回时看到。
    questions: list[Consult] = field(default_factory=list)
    #: 他正在等哪位同事回答，用来挡住互相等。
    waiting_on: str = ""
    #: 这张卡片已经问过几次同事。
    consults: int = 0
    #: 只是在回答同事的问题，没有卡片。
    answering: bool = False

    def take_inbox(self) -> list[str]:
        notes, self.inbox = self.inbox, []
        return notes

    def take_questions(self) -> list[Consult]:
        fresh = [q for q in self.questions if not q.shown and not q.answer.done()]
        for question in fresh:
            question.shown = True
        return fresh

    def drop_questions(self) -> None:
        """手上的活结束了：没回答的问题交还提问的人，由他改为直接问。"""
        for question in self.questions:
            if not question.answer.done():
                question.answer.set_result(None)
        self.questions.clear()


@dataclass
class TeamRun:
    thread_id: str
    stream_id: str
    #: 用户直接 @ 成员的轮次：中途发言不进来，照常排队成下一轮。
    direct: bool = False
    jobs: dict[str, MemberJob] = field(default_factory=dict)
    events: list[dict[str, Any]] = field(default_factory=list)
    #: 成员之间的问答，跟着下一批事件交回，自己不唤醒负责人。
    chatter: list[dict[str, Any]] = field(default_factory=list)
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    watcher: asyncio.Task | None = None

    def push(self, event: dict[str, Any]) -> None:
        self.events.append(event)
        self.wake.set()

    def note(self, event: dict[str, Any]) -> None:
        self.chatter.append(event)

    def take(self) -> list[dict[str, Any]]:
        events = [*self.chatter, *self.events]
        self.chatter, self.events = [], []
        self.wake.clear()
        return events


_runs: dict[str, TeamRun] = {}


def stream_alive(thread_id: str, stream_id: str) -> bool:
    """这一轮的流还在跑：取消登记表里还有它，且没被要求中止。"""
    event = cancel_state._stream_cancel_events.get(stream_id or thread_id)
    return event is not None and not event.is_set()


def find_run(thread_id: str) -> TeamRun | None:
    return _runs.get(thread_id)


def current_run(thread_id: str, *, direct: bool = False) -> TeamRun:
    """这一轮的登记；上一轮遗留的（流已换）先收掉。"""
    stream_id = current_stream_id.get() or ""
    run = _runs.get(thread_id)
    if run is not None and run.stream_id == stream_id:
        return run
    if run is not None:
        _stop_jobs(run)
    run = TeamRun(thread_id=thread_id, stream_id=stream_id, direct=direct)
    _runs[thread_id] = run
    run.watcher = asyncio.create_task(_watch(run))
    return run


def post_user_message(thread_id: str, text: str) -> bool:
    """用户在负责人忙的时候发言；这一轮已经不在等了就返回 False，由前端排成新的一轮。"""
    run = _runs.get(thread_id)
    if run is None or run.direct or not stream_alive(run.thread_id, run.stream_id):
        return False
    run.push({"type": EVENT_USER_MESSAGE, "text": text})
    return True


def _stop_jobs(run: TeamRun) -> list[asyncio.Task]:
    tasks = [job.task for job in run.jobs.values() if job.task is not None and not job.task.done()]
    for task in tasks:
        task.cancel()
    run.jobs.clear()
    if run.watcher is not None and run.watcher is not asyncio.current_task():
        run.watcher.cancel()
    return tasks


async def close_run(run: TeamRun) -> None:
    """取消还在跑的成员，执行中的卡片记为中断。"""
    if _runs.get(run.thread_id) is run:
        _runs.pop(run.thread_id, None)
    tasks = _stop_jobs(run)
    for task in tasks:
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await task
    if tasks:
        await record_quietly(run.thread_id, "interrupt_running")


async def _watch(run: TeamRun) -> None:
    try:
        while stream_alive(run.thread_id, run.stream_id):
            await asyncio.sleep(RUN_WATCH_INTERVAL_SECONDS)
    except asyncio.CancelledError:
        return
    logger.info("team run ended with %d member(s) still working", len(run.jobs))
    await close_run(run)
