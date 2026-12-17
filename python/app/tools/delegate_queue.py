"""排队派发的流程（#26）：亮卡片、外发 ``queued`` 与排位、等到名额后开跑，取消或超时时收尾卡片。

名额与队列本身在 ``delegate_admission``。两类排队：

- direct 直写名额被占（``direct_busy``）：只有后台 run 排队（在后台 task 里等）；同步 run
  仍然马上报 ``direct_busy``，不在工具调用里阻塞主轮次；
- 后台名额满（``background_limit``）：登记一个排队中的后台任务，立刻回给主 Agent ``status=queued``，
  名额让出来后才准备资源（取实例锁、分沙箱），不提前占沙箱。

等待放在可单独中止的 task 里（``await_subagent_task``）：用户在卡片上中止排队中的子代理照常生效；
派它的那一轮被中断时排队的任务一起撤掉。等满上限仍没轮到，按原错误码与原文案结束。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING

from app.agent.constants import WORKER_PHASE_QUEUED, WORKER_PHASE_RUNNING
from app.tools import delegate_admission as admission
from app.tools import delegate_background as bg
from app.tools import delegate_background_launch as bg_launch
from app.tools.delegate_cancel import SUBAGENT_CANCELLED_MESSAGE, SubagentCancelled, await_subagent_task
from app.tools.delegate_card import close_card
from app.tools.delegate_constants import (
    SUBAGENT_BACKGROUND_QUEUE_MAX_LENGTH,
    SUBAGENT_BACKGROUND_QUEUE_MAX_WAIT_SECONDS,
    SUBAGENT_DIRECT_QUEUE_MAX_WAIT_SECONDS,
    SUBAGENT_WAITING_FOR_BACKGROUND,
    SUBAGENT_WAITING_FOR_DIRECT,
)
from app.tools.delegate_limits import subagent_concurrency

if TYPE_CHECKING:
    from app.tools.delegate_run import SubagentRun

#: 排队收尾时 ``worker_done.error_type``。
QUEUE_TIMEOUT_ERROR_TYPE = "SubagentQueueTimeout"
QUEUE_CANCELLED_ERROR_TYPE = "SubagentCancelled"
#: 回给主 Agent 的排队提示。
QUEUED_NOTE = {
    SUBAGENT_WAITING_FOR_BACKGROUND: (
        "后台子代理名额已满，它在排队（第 {position} 位），等一个后台子代理结束就自动开始；"
        "排到之前不占沙箱。结论会自动送达，不要轮询、不要重复派发同一任务。"
    ),
    SUBAGENT_WAITING_FOR_DIRECT: (
        '本对话已有一个 workspace="direct" 的可写子代理在跑，它在排队（第 {position} 位），'
        "等前一个结束就自动开始。结论会自动送达，不要轮询、不要重复派发同一任务。"
    ),
}

Start = Callable[[], Awaitable[tuple[str, str]]]


async def _emit_queued(run: SubagentRun, position: int, waiting_for: str) -> None:
    await run._emit_state(WORKER_PHASE_QUEUED, {"position": position, "waiting_for": waiting_for})


def _claim_direct(run: SubagentRun) -> bool:
    if not admission.try_claim_direct(run.parent_thread_id):
        return False
    # 和占名额在同一段同步代码里记下：之后在任何 await 上被取消，release_direct 都能归还名额。
    run.direct = True
    return True


async def _wait(run: SubagentRun, kind: str, try_take: admission.TryTake, waiting_for: str, limit: float) -> bool:
    async def on_position(position: int) -> None:
        await _emit_queued(run, position, waiting_for)

    cancel_event = run.turn_cancel or admission.turn_cancel_event(run.spawn_key)
    task = asyncio.create_task(
        admission.wait_turn(run.parent_thread_id, kind, run.worker_id, try_take, on_position, limit, cancel_event)
    )
    admitted = await await_subagent_task(run.parent_thread_id, run.worker_id, task)
    if admitted:
        await run._emit_state(WORKER_PHASE_RUNNING, {})
    return bool(admitted)


async def wait_direct(run: SubagentRun) -> str | None:
    """direct 名额被占时排队；取到名额返回 None（名额已占、``run.direct`` 已设），否则返回给主 Agent 的结果。

    只有后台 run 走到这里（见 ``delegate_dialog.acquire_instance``）。超时报原来的 ``direct_busy``；
    用户在卡片上中止报中止；那一轮被中断时后台 run 抛 ``TurnCancelled`` 由后台任务撤掉登记。
    任何一条路径上已经占到名额的都先归还，不让名额永久泄漏。
    """
    await run.emit_spawned()
    try:
        admitted = await _wait(
            run,
            admission.KIND_DIRECT,
            lambda: _claim_direct(run),
            SUBAGENT_WAITING_FOR_DIRECT,
            SUBAGENT_DIRECT_QUEUE_MAX_WAIT_SECONDS,
        )
    except admission.TurnCancelled:
        run.release_direct()
        if run.background:
            raise
        await close_card(run, "", cancelled=True, error_type=QUEUE_CANCELLED_ERROR_TYPE)
        return SUBAGENT_CANCELLED_MESSAGE
    except SubagentCancelled:
        run.release_direct()
        await close_card(run, "", cancelled=True, error_type=QUEUE_CANCELLED_ERROR_TYPE)
        return SUBAGENT_CANCELLED_MESSAGE
    except BaseException:
        # 整轮取消 / 后台任务被取消时可能已占到名额（如外发 running 时），没人再收。
        run.release_direct()
        raise
    if admitted:
        return None
    busy = admission.direct_busy_error()
    await close_card(run, busy, cancelled=False, error_type=QUEUE_TIMEOUT_ERROR_TYPE)
    return busy


def background_decision(run: SubagentRun) -> str | None:
    """后台派发能不能直接开：None = 直接开（已预留名额）；``""`` = 排队；其它 = 队列已满，原样报 ``background_limit``。

    直接开时在判定的同一段同步代码里预留名额（``run.background_reserved``）：prepare 的 await 期间
    并行的派发和排队的人都看得到它已占用。没开成由 ``release_background_slot`` 还回，登记后转正。
    """
    parent_thread_id = run.parent_thread_id
    contended = admission.contended(parent_thread_id, admission.KIND_BACKGROUND)
    limit_error = bg_launch.background_limit_error(parent_thread_id)
    if limit_error is None and not contended:
        admission.reserve_background(parent_thread_id, run.worker_id)
        run.background_reserved = True
        return None
    if admission.queue_length(parent_thread_id, admission.KIND_BACKGROUND) >= SUBAGENT_BACKGROUND_QUEUE_MAX_LENGTH:
        return limit_error or bg_launch.background_limit_json()
    return ""


def _take_slot(job: bg.BackgroundJob) -> bool:
    # 看已占用（在跑 + 预留），不只看已登记的：还在 prepare 的直接派发也算。
    if bg_launch.occupied_count(job.parent_thread_id) >= subagent_concurrency():
        return False
    job.waiting_for, job.holds_slot = "", True
    return True


def launch_queued(
    run: SubagentRun, start: Start, waiting_for: str = SUBAGENT_WAITING_FOR_BACKGROUND, *, note: str = ""
) -> str:
    """登记一个排队中的后台任务并立刻返回 ``status=queued``；轮到了才调 ``start`` 准备资源并开跑。

    等后台名额的先在这里排队、不占名额；等 direct 名额的已占一个后台名额，在 ``start`` 里排 direct 队。
    ``note`` 是档位或模型回落的说明，和不排队的派发一样附在回给主 Agent 的 note 里。
    """
    for_slot = waiting_for == SUBAGENT_WAITING_FOR_BACKGROUND
    kind = admission.KIND_BACKGROUND if for_slot else admission.KIND_DIRECT
    job = bg.BackgroundJob(
        run.parent_thread_id,
        run.worker_id,
        run.name,
        run.display_title,
        run.spawn_key,
        waiting_for=waiting_for,
        holds_slot=not for_slot,
    )
    position = admission.enqueue(run.parent_thread_id, kind, run.worker_id)
    run.turn_cancel = admission.turn_cancel_event(run.spawn_key)

    async def body() -> tuple[str, str]:
        if not for_slot:
            return await _start(run, start)
        await run.emit_spawned()
        try:
            admitted = await _wait(
                run,
                admission.KIND_BACKGROUND,
                lambda: _take_slot(job),
                SUBAGENT_WAITING_FOR_BACKGROUND,
                SUBAGENT_BACKGROUND_QUEUE_MAX_WAIT_SECONDS,
            )
        except SubagentCancelled:
            await close_card(run, "", cancelled=True, error_type=QUEUE_CANCELLED_ERROR_TYPE)
            return SUBAGENT_CANCELLED_MESSAGE, bg.STATUS_CANCELLED
        except admission.TurnCancelled:
            return await _withdraw(run)
        if not admitted:
            limit = bg_launch.background_limit_json()
            await close_card(run, limit, cancelled=False, error_type=QUEUE_TIMEOUT_ERROR_TYPE)
            return limit, bg.STATUS_ERROR
        return await _start(run, start)

    launched = bg_launch.launch(
        job, body(), extra=json.loads(queued_reply(run.worker_id, run.name, position, waiting_for, note))
    )
    if job.task is not None:
        # task 还没开始就被取消时协程不会跑到 finally，排队位置在这里兜底让出。
        job.task.add_done_callback(lambda _task: admission.discard(run.parent_thread_id, kind, run.worker_id))
    return launched


async def _start(run: SubagentRun, start: Start) -> tuple[str, str]:
    try:
        return await start()
    except admission.TurnCancelled:
        return await _withdraw(run)


async def _withdraw(run: SubagentRun) -> tuple[str, str]:
    """派它的那一轮被中断：撤掉排队中的登记，结论不送达、也不会以后自己跑起来。"""
    await close_card(run, "", cancelled=True, error_type=QUEUE_CANCELLED_ERROR_TYPE)
    bg.withdraw(run.parent_thread_id, run.worker_id)
    return SUBAGENT_CANCELLED_MESSAGE, bg.STATUS_CANCELLED


def queued_reply(worker_id: str, name: str, position: int, waiting_for: str, note: str = "") -> str:
    """排队的后台 run（等后台名额或 direct 名额）回给主 Agent 的结果：status=queued，排第几位、在等什么。"""
    queued_note = QUEUED_NOTE[waiting_for].format(position=position)
    return json.dumps(
        {
            "ok": True,
            "status": WORKER_PHASE_QUEUED,
            "worker_id": worker_id,
            "name": name,
            "position": position,
            "waiting_for": waiting_for,
            "note": "\n".join(filter(None, (queued_note, note))),
        },
        ensure_ascii=False,
    )
