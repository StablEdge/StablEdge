"""终端后台等待：``terminal`` 的 ``wait`` 带 ``background=true`` 时，等待挂到后台，条件到点后送达 agent。

复用后台子代理的整套设施（``delegate_background`` 登记、``background_inbox`` 送达、前端轮询唤醒、
输入框上方的等待提示条与 ✕ 中止），登记的 ``kind`` 是 ``terminal``。

- 必须有中止条件：命令跑完（``until="command_done"``，需要 shell 能报告命令结束）或输出命中 ``pattern``；
  两者都给时先到先算。到点只送达、不结束进程（dev server 命中就绪日志后照常跑）。
- 安全上限 ``timeout``（默认且最大 1 小时）：到了也送达一条"仍在运行"，进程不动。
- 用户在提示条上点 ✕：关掉这个终端，送达"用户终止了"。
- 出错立即唤醒：后台那次 wait 带 ``wake_on_failure``，新输出出现失败迹象时宿主提前返回并给出
  ``failure_line``（门槛见 ``src-tauri/src/terminal/outcome/wait_failure.rs``），送达「输出出现失败迹象」并记 error，
  进程不动。同步探测不带：那 2 秒里的报错留给后台那次（同一起点）看。

送达正文末尾与前台 wait 一样带 ``[shell_end …]``：登记的四种状态与 ShellOutcome 的对应是
done/error → 宿主给的 command_done / pattern_matched / exited，timeout → still_running，
cancelled → 用户点 ✕ 为 cancelled、应用退出打断为 interrupted（这两个只有 sidecar 知道）。
等待本身出错（宿主不可达等）时优先用宿主错误体里的 outcome，没有就记 interrupted（命令是否跑完未知）。
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Callable
from typing import Any

from app.ipc.generated_constants import SHELL_END_REASON_CANCELLED, SHELL_END_REASON_INTERRUPTED
from app.runtime.detached_context import spawn_detached
from app.tools import delegate_background as bg
from app.tools.delegate_background_launch import background_allowed
from app.tools.delegate_cancel import register_subagent_task, unregister_subagent_task, was_user_cancelled
from app.tools.shell_outcome import append_outcome, append_shell_end, local_outcome, outcome_from_error

logger = logging.getLogger(__name__)

TERMINAL_JOB_NAME = "terminal"
TERMINAL_BACKGROUND_MAX = 5
TERMINAL_BACKGROUND_MAX_TIMEOUT_SECONDS = 3600
#: 后台前先同步等这么久：命令已经跑完就直接给结果，顺便探出 shell 能否报告命令结束。
PROBE_SECONDS = 2
OUTPUT_TAIL_LINES = 40
OUTPUT_TAIL_CHARS = 4000
UNTIL_COMMAND_DONE = "command_done"
#: 宿主 wait 回包里「因失败迹象提前返回」的那一行（``TerminalWaitResult.failure_line``）。
FAILURE_LINE_FIELD = "failure_line"

BACKGROUND_WAIT_NOTE = (
    "已在后台等待这个终端。继续做不依赖它结果的事，或直接结束本轮；条件到点后结果会自动送达："
    "你还在本轮时插在你下一步之前，本轮已结束时会自动唤醒新一轮。"
    "不要轮询、不要对同一终端再发 wait。"
)

Proxy = Any
RememberCursor = Callable[[str, dict], Any]


def _error(code: str, message: str) -> str:
    return json.dumps({"error": {"code": code, "message": message}}, ensure_ascii=False)


def _tail(text: str) -> str:
    lines = text.strip().splitlines()[-OUTPUT_TAIL_LINES:]
    out = "\n".join(lines)
    return out[-OUTPUT_TAIL_CHARS:]


def _elapsed(seconds: float) -> str:
    total = int(seconds)
    return f"{total // 60}分{total % 60}秒" if total >= 60 else f"{total}秒"


def _reached(result: dict) -> bool:
    return bool(result.get("command_done") or result.get("matched") or result.get("completed"))


def format_outcome(shell_id: str, result: dict, elapsed: float, limit: int) -> tuple[str, str]:
    """把一次 wait 的结果写成送达给 agent 的正文与登记状态。"""
    failure_line = result.get(FAILURE_LINE_FIELD)
    if result.get("matched"):
        status, head = bg.STATUS_DONE, "输出命中了设定的 pattern（进程未结束，仍在运行）"
    elif result.get("command_done") and result.get("command_exit_code") is None:
        status = bg.STATUS_DONE
        head = "命令已回到提示符，但读不到退出码；成败以输出为准"
    elif result.get("command_done"):
        code = result.get("command_exit_code")
        status = bg.STATUS_DONE if code == 0 else bg.STATUS_ERROR
        head = f"命令已跑完，退出码 {code}"
    elif result.get("completed"):
        code = result.get("exit_code")
        status = bg.STATUS_DONE if code == 0 else bg.STATUS_ERROR
        head = f"终端进程已退出，退出码 {code}"
    elif failure_line:
        status = bg.STATUS_ERROR
        head = f"输出出现失败迹象：{failure_line}（进程未结束，仍在运行；确认后决定修复、结束还是继续后台等待）"
    else:
        status = bg.STATUS_TIMEOUT
        head = f"等了 {_elapsed(limit)} 仍未满足条件，命令还在运行；要继续等就再发一次后台 wait"
    parts = [f"shell_id={shell_id} · {head} · 等待 {_elapsed(elapsed)}"]
    cursor = result.get("cursor")
    if cursor is not None:
        parts.append(f"[cursor: {cursor}]")
    tail = _tail(result.get("output_delta") or "")
    if tail:
        parts.append(f"[output 尾部]\n{tail}")
    parts.append("完整输出用 terminal 的 read action 查看。")
    return append_shell_end("\n".join(parts), result), status


async def start(
    proxy: Proxy,
    *,
    shell_id: str,
    pattern: str,
    until: str,
    timeout: int,
    from_cursor: int,
    title: str,
    worker_id: str,
    parent_thread_id: str,
    stream_id: str,
    meta: dict[str, Any],
    fs_thread_id: str | None,
    remember_cursor: RememberCursor,
    format_sync: Callable[[dict], str],
) -> str:
    until_done = until == UNTIL_COMMAND_DONE
    if not until_done and not pattern:
        return _error(
            "stop_condition_required",
            '后台等待必须设置中止条件：until="command_done"（等命令跑完）或 pattern（等输出出现某个关键字）',
        )
    if not background_allowed(meta, parent_thread_id):
        return _error("background_unavailable", "当前会话不能后台等待，结果没人接收；改用不带 background 的 wait")
    if bg.watching_shell(parent_thread_id, shell_id):
        return _error("already_watching", f"终端 {shell_id} 已有一个后台等待在跑，结果会自动送达，不要重复等待")
    if bg.running_count(parent_thread_id, bg.KIND_TERMINAL) >= TERMINAL_BACKGROUND_MAX:
        return _error("background_limit", f"本对话已有 {TERMINAL_BACKGROUND_MAX} 个终端后台等待在跑")

    limit = max(PROBE_SECONDS, min(timeout, TERMINAL_BACKGROUND_MAX_TIMEOUT_SECONDS))
    until_arg = UNTIL_COMMAND_DONE if until_done else None

    async def _wait(secs: int, *, wake_on_failure: bool = False) -> dict:
        return await proxy.terminal_wait(
            shell_id,
            secs,
            pattern=pattern or None,
            from_cursor=from_cursor,
            until=until_arg,
            thread_id=fs_thread_id,
            wake_on_failure=wake_on_failure,
        )

    try:
        probe = await _wait(PROBE_SECONDS)
    except Exception as e:
        return f"[error] {e}"
    if _reached(probe):
        remember_cursor(shell_id, probe)
        return format_sync(probe)
    if until_done and not pattern and not probe.get("command_done_supported"):
        return _error(
            "stop_condition_required",
            "这个终端（CMD / 自定义 shell / SSH）报告不了命令何时结束，后台等待请改用 pattern："
            "选命令结束时一定会打印的关键字",
        )

    job = bg.BackgroundJob(
        parent_thread_id, worker_id, TERMINAL_JOB_NAME, title, stream_id, kind=bg.KIND_TERMINAL, shell_id=shell_id
    )
    bg.register(job)

    async def _runner() -> None:
        started = time.monotonic()
        try:
            result = await _wait(limit, wake_on_failure=True)
        except asyncio.CancelledError:
            if was_user_cancelled(parent_thread_id, worker_id):
                await _kill_quietly(proxy, shell_id, fs_thread_id)
                text = f"用户终止了终端 {shell_id} 里的命令（终端已关闭）；除非用户要求，不要重新运行。"
                text = append_outcome(text, local_outcome(SHELL_END_REASON_CANCELLED))
            else:
                text = f"对终端 {shell_id} 的后台等待被中断（应用退出或重启），命令是否跑完未知。"
                text = append_outcome(text, local_outcome(SHELL_END_REASON_INTERRUPTED))
            bg.finish(parent_thread_id, worker_id, bg.STATUS_CANCELLED, text)
            raise
        except Exception as e:
            logger.warning("terminal background wait failed shell_id=%s: %s", shell_id, e)
            text = f"对终端 {shell_id} 的后台等待出错：{e}"
            text = append_outcome(text, outcome_from_error(e) or local_outcome(SHELL_END_REASON_INTERRUPTED))
            bg.finish(parent_thread_id, worker_id, bg.STATUS_ERROR, text)
            return
        finally:
            unregister_subagent_task(parent_thread_id, worker_id, task)
        remember_cursor(shell_id, result)
        text, status = format_outcome(shell_id, result, time.monotonic() - started + PROBE_SECONDS, limit)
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
            "shell_id": shell_id,
            "note": BACKGROUND_WAIT_NOTE,
        },
        ensure_ascii=False,
    )


async def _kill_quietly(proxy: Proxy, shell_id: str, fs_thread_id: str | None) -> None:
    try:
        await proxy.terminal_kill(shell_id, thread_id=fs_thread_id)
    except Exception as e:
        logger.warning("terminal kill after user cancel failed shell_id=%s: %s", shell_id, e)
