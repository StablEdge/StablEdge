"""``sleep`` 的后台计时：到点把唤醒送达本对话的 agent。

照搬 ``cicd_background``：复用后台子代理的整套设施（``delegate_background`` 登记、送达、前端轮询
唤醒、输入框上方的提示条与 ✕ 中止），只把等待条件换成纯计时。登记的 ``kind`` 是 ``sleep``，
``title`` 存原因，``shell_id`` 存唤醒时刻（epoch 毫秒，前端据此显示「将在 HH:MM 唤醒」）。

- 到点送达挂起时刻、预定时长、原因，并要求 agent 继续原计划；
- 期间用户发过消息（新一轮或运行中插话，见 ``note_user_message``）不取消，送达正文附标记；
- 用户点 ✕、对话被删除（前端删除对话时经同一条中止通道停掉它）或应用退出：撤回登记，不再送达；
- 不持久化：登记表只在 sidecar 内存里，应用重启后挂起的 sleep 会丢失。
"""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from app.runtime.detached_context import spawn_detached
from app.tools import delegate_background as bg
from app.tools.delegate_background_launch import background_allowed
from app.tools.delegate_cancel import register_subagent_task, unregister_subagent_task
from app.tools.sleep_constants import (
    MS_PER_SECOND,
    SECONDS_PER_MINUTE,
    SLEEP_CLOCK_FORMAT,
    SLEEP_ERR_BACKGROUND_LIMIT,
    SLEEP_ERR_BACKGROUND_UNAVAILABLE,
    SLEEP_ERR_REASON_REQUIRED,
    SLEEP_ERR_TOO_LONG,
    SLEEP_ERR_TOO_SHORT,
    SLEEP_JOB_KIND,
    SLEEP_JOB_NAME,
    SLEEP_MAX_PER_THREAD,
    SLEEP_MAX_SECONDS,
    SLEEP_MIN_SECONDS,
)

Sleeper = Callable[[float], Awaitable[Any]]
Clock = Callable[[], float]

#: 不算用户发言的系统轮（与 ``MessageRequest.system_origin`` 取值一致；question_answer 带用户的回答，算）。
#: scheduled_task 是对话定时到点由宿主发起的无人值守轮，同样不是用户发言。
NON_USER_SYSTEM_ORIGINS = frozenset({"subagent_results", "peer_message", "plugin_resume", "scheduled_task"})

SCHEDULED_NOTE = (
    "已挂起 sleep，到点后会自动唤醒本对话：你还在本轮时插在你下一步之前，本轮已结束时自动唤醒新一轮。"
    "现在可以直接结束本轮。不要再用 sleep 轮询；应用重启后挂起的 sleep 会丢失。"
)
USER_MESSAGED_MARK = "等待期间用户发过消息：先看用户最新的消息，再判断原计划是否仍然适用。"


@dataclass
class _Sleeper:
    user_messaged: bool = False


#: 本进程里每个对话还在计时的 sleep：worker_id → 期间是否收到过用户消息。
_sleepers: dict[str, dict[str, _Sleeper]] = {}


def _error(code: str, message: str) -> str:
    return json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False)


def _duration(seconds: int) -> str:
    minutes, rest = divmod(int(seconds), SECONDS_PER_MINUTE)
    if not minutes:
        return f"{rest}秒"
    return f"{minutes}分{rest}秒" if rest else f"{minutes}分钟"


def clock_label(epoch: float) -> str:
    """本地时间的 HH:MM。"""
    return datetime.fromtimestamp(epoch).strftime(SLEEP_CLOCK_FORMAT)


def note_user_message(thread_id: str) -> None:
    """该对话收到一条用户消息（新一轮或运行中插话）：给它名下还在计时的 sleep 打标记。"""
    for state in (_sleepers.get(thread_id) or {}).values():
        state.user_messaged = True


def note_message_request(req: Any) -> None:
    """``/stream`` 入口调用：真正的用户发言才打标记（系统唤醒轮、来信、恢复、仅压缩都不算）。"""
    if getattr(req, "system_origin", None) in NON_USER_SYSTEM_ORIGINS:
        return
    if getattr(req, "resume", False) or getattr(req, "harness_resume", False) or getattr(req, "compact_only", False):
        return
    note_user_message(str(getattr(req, "thread_id", "") or ""))


def format_wake(started_at: float, seconds: int, reason: str, user_messaged: bool) -> str:
    """到点送达的正文。"""
    lines = [
        f"这是本对话的 Agent 在 {clock_label(started_at)} 挂的 sleep，预定 {_duration(seconds)}，现已到点。",
        f"原因：{reason}",
        "现在继续做原计划的事。",
    ]
    if user_messaged:
        lines.append(USER_MESSAGED_MARK)
    return "\n".join(lines)


def validate(seconds: int, reason: str) -> str:
    """参数不合法时返回结构化错误，合法返回空串。"""
    if not reason.strip():
        return _error(SLEEP_ERR_REASON_REQUIRED, "reason 必填：写清到点后要做什么，唤醒时会原样带回")
    if seconds < SLEEP_MIN_SECONDS:
        return _error(SLEEP_ERR_TOO_SHORT, f"sleep 最短 {SLEEP_MIN_SECONDS} 秒；更短的等待不需要挂到后台")
    if seconds > SLEEP_MAX_SECONDS:
        return _error(
            SLEEP_ERR_TOO_LONG,
            f"sleep 最长 {SLEEP_MAX_SECONDS} 秒（{SLEEP_MAX_SECONDS // SECONDS_PER_MINUTE} 分钟）；"
            "超过 60 分钟请分段，到点后再挂一次",
        )
    return ""


def _forget(parent_thread_id: str, worker_id: str) -> None:
    bucket = _sleepers.get(parent_thread_id)
    if bucket is None:
        return
    bucket.pop(worker_id, None)
    if not bucket:
        _sleepers.pop(parent_thread_id, None)


async def start(
    *,
    seconds: int,
    reason: str,
    worker_id: str,
    parent_thread_id: str,
    stream_id: str,
    meta: dict[str, Any],
    sleeper: Sleeper = asyncio.sleep,
    clock: Clock = time.time,
) -> str:
    error = validate(seconds, reason)
    if error:
        return error
    if not background_allowed(meta, parent_thread_id):
        return _error(SLEEP_ERR_BACKGROUND_UNAVAILABLE, "当前会话不能后台等待，到点没人接收唤醒；不要用 sleep")
    if bg.running_count(parent_thread_id, SLEEP_JOB_KIND) >= SLEEP_MAX_PER_THREAD:
        return _error(
            SLEEP_ERR_BACKGROUND_LIMIT, f"本对话已有 {SLEEP_MAX_PER_THREAD} 个 sleep 在等；等其中一个到点后再挂"
        )

    reason = reason.strip()
    started_at = clock()
    wake_at = started_at + seconds
    job = bg.BackgroundJob(
        parent_thread_id,
        worker_id,
        SLEEP_JOB_NAME,
        reason,
        stream_id,
        kind=SLEEP_JOB_KIND,
        shell_id=str(int(wake_at * MS_PER_SECOND)),
    )
    state = _Sleeper()
    _sleepers.setdefault(parent_thread_id, {})[worker_id] = state
    bg.register(job)

    async def _runner() -> None:
        try:
            await sleeper(seconds)
        except asyncio.CancelledError:
            # 用户点 ✕、对话被删除或应用退出：撤回登记，到点也不再送达。
            bg.withdraw(parent_thread_id, worker_id)
            raise
        finally:
            unregister_subagent_task(parent_thread_id, worker_id, task)
            _forget(parent_thread_id, worker_id)
        bg.finish(
            parent_thread_id,
            worker_id,
            bg.STATUS_DONE,
            format_wake(started_at, seconds, reason, state.user_messaged),
        )

    task = spawn_detached(_runner())
    job.task = task
    register_subagent_task(parent_thread_id, worker_id, task)
    return json.dumps(
        {
            "ok": True,
            "status": bg.STATUS_RUNNING,
            "background": True,
            "worker_id": worker_id,
            "seconds": seconds,
            "reason": reason,
            "wake_at": clock_label(wake_at),
            "wake_at_ms": int(wake_at * MS_PER_SECOND),
            "note": SCHEDULED_NOTE,
        },
        ensure_ascii=False,
    )


def reset_for_tests() -> None:
    _sleepers.clear()
