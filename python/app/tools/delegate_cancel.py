"""按子任务（worker）粒度的中止登记。

整轮 `/cancel` 会停掉主对话；这里只取消某一次 ``subagent_tool`` 调用里跑着的子图，
主 agent 拿到"已被用户中止"的工具结果后照常继续。

子图跑在独立的 ``asyncio.Task`` 里（见 ``delegate._run_subagent``）：取消它不会连带
取消主图所在的 task。键是 ``(parent_thread_id, worker_id)``——``worker_id`` 即该次
调用的 ``tool_call_id``，前端的子任务卡片直接持有。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Literal

logger = logging.getLogger(__name__)

SubagentCancelOutcome = Literal["cancelled", "not_running"]

# 回给主 agent 的工具结果：说明没有结论，并阻止它自作主张把同一任务再派一次。
SUBAGENT_CANCELLED_MESSAGE = "该子任务已被用户中止，没有产出结论；除非用户明确要求，不要重新委派同一任务。"

_running: dict[tuple[str, str], asyncio.Task] = {}
_user_cancelled: set[tuple[str, str]] = set()


class SubagentCancelled(Exception):
    """子任务被用户单独中止（区别于整轮取消引起的 ``CancelledError``）。"""


def register_subagent_task(parent_thread_id: str, worker_id: str, task: asyncio.Task) -> None:
    _running[(parent_thread_id, worker_id)] = task


def unregister_subagent_task(parent_thread_id: str, worker_id: str, task: asyncio.Task) -> None:
    key = (parent_thread_id, worker_id)
    if _running.get(key) is task:
        _running.pop(key, None)
    _user_cancelled.discard(key)


def cancel_subagent(parent_thread_id: str, worker_id: str) -> SubagentCancelOutcome:
    key = (parent_thread_id, worker_id)
    task = _running.get(key)
    if task is None or task.done():
        outcome: SubagentCancelOutcome = "not_running"
    else:
        _user_cancelled.add(key)
        task.cancel()
        outcome = "cancelled"
    logger.info("subagent cancel worker_id=%s outcome=%s", worker_id, outcome)
    return outcome


def running_workers(parent_thread_id: str) -> list[str]:
    """本进程里该对话正在跑的子图（同步、后台、Team 成员都经 ``await_subagent_task`` 登记）。"""
    return sorted(
        worker_id
        for (thread_id, worker_id), task in list(_running.items())
        if thread_id == parent_thread_id and not task.done()
    )


def was_user_cancelled(parent_thread_id: str, worker_id: str) -> bool:
    """在被取消的 task 里区分"用户单独中止"与整轮取消、进程退出。"""
    return (parent_thread_id, worker_id) in _user_cancelled


async def await_subagent_task(parent_thread_id: str, worker_id: str, task: asyncio.Task):
    """等待子图 task；用户单独中止时抛 ``SubagentCancelled``，整轮取消照常向上抛。"""
    register_subagent_task(parent_thread_id, worker_id, task)
    try:
        return await task
    except asyncio.CancelledError:
        current = asyncio.current_task()
        outer_cancelling = current is not None and current.cancelling() > 0
        if (parent_thread_id, worker_id) in _user_cancelled and not outer_cancelling:
            raise SubagentCancelled() from None
        raise
    finally:
        unregister_subagent_task(parent_thread_id, worker_id, task)
