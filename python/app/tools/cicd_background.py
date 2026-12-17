"""CI/CD 运行后台等待：``cicd(action="wait")`` 把等待挂到后台，运行结束后送达 agent。

复用后台子代理的整套设施（``delegate_background`` 登记、送达、前端轮询唤醒、输入框上方的
提示条与 ✕ 中止），登记的 ``kind`` 是 ``ci``，``shell_id`` 字段存运行 ID。

- 每 ``CICD_WAIT_POLL_SECONDS`` 秒经宿主取一次运行详情（宿主 tracker 也在跟踪，这里只读）；
- 到终态送达状态与失败任务清单，提示用 ``logs`` 看失败日志；
- 到安全上限仍未结束送达"仍在运行"；用户点 ✕ 只停止等待，不取消平台上的运行。
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

from app.runtime.detached_context import spawn_detached
from app.tools import delegate_background as bg
from app.tools.cicd_constants import (
    CICD_JOB_NAME,
    CICD_WAIT_MAX_PER_THREAD,
    CICD_WAIT_MAX_SECONDS,
    CICD_WAIT_POLL_SECONDS,
)
from app.tools.delegate_background_launch import background_allowed
from app.tools.delegate_cancel import register_subagent_task, unregister_subagent_task, was_user_cancelled

logger = logging.getLogger(__name__)

#: 取一次运行详情：``run_id`` → 宿主 ``detail`` 的返回。
FetchDetail = Callable[[str], Awaitable[dict[str, Any]]]

FAILED_STATES = frozenset({"failed"})
SUCCESS_STATES = frozenset({"success", "skipped"})

BACKGROUND_WAIT_NOTE = (
    "已在后台等待这次运行。继续做不依赖它结果的事，或直接结束本轮；运行结束后结果会自动送达："
    "你还在本轮时插在你下一步之前，本轮已结束时会自动唤醒新一轮。不要轮询、不要对同一运行再发 wait。"
)


def _error(code: str, message: str) -> str:
    return json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False)


def _elapsed(seconds: float) -> str:
    total = int(seconds)
    return f"{total // 60}分{total % 60}秒" if total >= 60 else f"{total}秒"


def format_outcome(run_id: str, detail: dict[str, Any] | None, elapsed: float) -> tuple[str, str]:
    """把运行详情写成送达正文与登记状态；``detail`` 为空或未到终态表示等到了上限。"""
    run = (detail or {}).get("run") or {}
    state = str(run.get("state") or "")
    title = f"运行 {run.get('name') or ''} #{run.get('number') or run_id}".replace("  ", " ")
    if not (detail or {}).get("terminal"):
        head = f"{title} 等了 {_elapsed(elapsed)} 仍未结束（当前 {state or '未知'}）；要继续等就再发一次 wait"
        return head, bg.STATUS_TIMEOUT
    lines = [f"{title} 已结束：{state} · 等待 {_elapsed(elapsed)}"]
    if run.get("webUrl"):
        lines.append(f"平台页面：{run['webUrl']}")
    failed = [job for job in (detail or {}).get("jobs") or [] if str(job.get("state")) in FAILED_STATES]
    for job in failed:
        lines.append(f"- 失败任务 {job.get('name')}（job_id={job.get('id')}）")
    if failed:
        lines.append(
            '用 cicd(action="logs", ci_run_id=..., job_id=...) 查看失败日志，日志里的本地文件位置可直接打开修改。'
        )
    status = bg.STATUS_DONE if state in SUCCESS_STATES else bg.STATUS_ERROR
    return "\n".join(lines), status


async def start(
    fetch: FetchDetail,
    *,
    run_id: str,
    timeout: int,
    title: str,
    worker_id: str,
    parent_thread_id: str,
    stream_id: str,
    meta: dict[str, Any],
) -> str:
    if not run_id:
        return _error("run_id_required", "wait 需要 ci_run_id（先用 status / runs 找到运行）")
    if not background_allowed(meta, parent_thread_id):
        return _error("background_unavailable", "当前会话不能后台等待，结果没人接收；改用 detail 查看当前状态")
    if bg.watching(parent_thread_id, bg.KIND_CI, run_id):
        return _error("already_watching", f"运行 {run_id} 已有一个后台等待在跑，结果会自动送达，不要重复等待")
    if bg.running_count(parent_thread_id, bg.KIND_CI) >= CICD_WAIT_MAX_PER_THREAD:
        return _error("background_limit", f"本对话已有 {CICD_WAIT_MAX_PER_THREAD} 个 CI/CD 后台等待在跑")

    try:
        probe = await fetch(run_id)
    except Exception as e:  # noqa: BLE001 -- 网关错误以文本回给模型
        return f"[error] {e}"
    if probe.get("terminal"):
        return format_outcome(run_id, probe, 0)[0]

    limit = max(CICD_WAIT_POLL_SECONDS, min(timeout, CICD_WAIT_MAX_SECONDS))
    job = bg.BackgroundJob(
        parent_thread_id, worker_id, CICD_JOB_NAME, title, stream_id, kind=bg.KIND_CI, shell_id=run_id
    )
    bg.register(job)

    async def _runner() -> None:
        started = time.monotonic()
        detail: dict[str, Any] | None = probe
        try:
            while time.monotonic() - started < limit:
                await asyncio.sleep(CICD_WAIT_POLL_SECONDS)
                try:
                    detail = await fetch(run_id)
                except Exception as e:  # noqa: BLE001 -- 网络抖动不终止等待，下一轮再取
                    logger.warning("cicd wait poll failed run_id=%s: %s", run_id, e)
                    continue
                if detail.get("terminal"):
                    break
        except asyncio.CancelledError:
            if was_user_cancelled(parent_thread_id, worker_id):
                text = f"用户停止了对运行 {run_id} 的等待（平台上的运行没有取消）；除非用户要求，不要再等。"
            else:
                text = f"对运行 {run_id} 的后台等待被中断（应用退出或重启），运行状态未知。"
            bg.finish(parent_thread_id, worker_id, bg.STATUS_CANCELLED, text)
            raise
        finally:
            unregister_subagent_task(parent_thread_id, worker_id, task)
        text, status = format_outcome(run_id, detail, time.monotonic() - started)
        bg.finish(parent_thread_id, worker_id, status, text)

    task = spawn_detached(_runner())
    job.task = task
    register_subagent_task(parent_thread_id, worker_id, task)
    return json.dumps(
        {
            "ok": True,
            "status": bg.STATUS_RUNNING,
            "background": True,
            "worker_id": worker_id,
            "run_id": run_id,
            "note": BACKGROUND_WAIT_NOTE,
        },
        ensure_ascii=False,
    )
