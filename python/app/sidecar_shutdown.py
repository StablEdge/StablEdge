"""宿主要 sidecar 退出时，让进程限时收尾并真正退出。

退出信号是管道通知 `shutdown`，或宿主关 stdin / 管道断开（见 `app.sidecar_pipe_serve`）。管道会话登记成
「可退出的服务」（[`register`]），[`request_exit`] 置 `should_exit` 让会话结束、取消在途请求。

Q278-2 / Q-286 的规矩照旧：先置退出，长轮询经 [`unless_exiting`] 立即返回；资源清理限时
（[`run_cleanup`]）；清理完再起退出看门狗（[`arm_exit_watchdog`]）：过 `EXIT_WATCHDOG_SECS` 进程还在
（如卡在非守护线程上）就直接结束。两者合计须小于宿主的 `SHUTDOWN_EXIT_WAIT_SECS`（3 s），
宿主等不到才强杀并打 WARN。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import sys
import threading
from collections.abc import Awaitable, Callable
from typing import Protocol, TypeVar

T = TypeVar("T")

# 资源清理的上限；超过就不等了，剩下的随进程结束。
CLEANUP_BUDGET_SECS = 1.0
# 清理做完后进程还没退出时，再等这么久就直接结束进程（退出码 0）。
# 清理 + 看门狗须小于宿主的 SHUTDOWN_EXIT_WAIT_SECS（3）。
EXIT_WATCHDOG_SECS = 0.5


class _ExitableServer(Protocol):
    should_exit: bool


_server: _ExitableServer | None = None
_exit_requested = False
# 退出开始时置上，叫醒正在等的长轮询；登记新 Server 时重建（单测每条用例一个事件循环）。
_exiting = asyncio.Event()


def register(server: _ExitableServer | None) -> None:
    """登记当前进程的可退出服务（管道会话；`None` 表示清除）。"""
    global _server, _exit_requested, _exiting
    _server = server
    _exit_requested = False
    _exiting = asyncio.Event()


def _mark_exit() -> None:
    if _server is not None:
        _server.should_exit = True


def request_exit() -> bool:
    """在当前处理函数返回后让服务退出。返回是否有可退出的服务。"""
    global _exit_requested
    if _server is None:
        logging.info("sidecar shutdown: no registered server, host will stop the process")
        return False
    _exit_requested = True
    _exiting.set()
    try:
        # call_soon：当前处理函数先返回，再结束会话。
        asyncio.get_running_loop().call_soon(_mark_exit)
    except RuntimeError:
        _mark_exit()
    logging.info("sidecar shutdown: server exit requested")
    return True


async def unless_exiting(wait: Awaitable[T], on_exit: Callable[[], T]) -> T:
    """跑长等待 `wait`；退出开始后不再等，取消它并返回 `on_exit()`。

    长轮询原来要等满自己的上限，把优雅退出拖到宽限用完、被强行取消（Q-286）。
    """
    task = asyncio.ensure_future(wait)
    exiting = asyncio.ensure_future(_exiting.wait())
    try:
        await asyncio.wait({task, exiting}, return_when=asyncio.FIRST_COMPLETED)
    finally:
        exiting.cancel()
        if not task.done():
            task.cancel()
    if task.done() and not task.cancelled():
        return task.result()
    return on_exit()


async def run_cleanup(cleanup: Awaitable[None]) -> bool:
    """限时跑端点里的资源清理。返回是否在 `CLEANUP_BUDGET_SECS` 内做完。"""
    try:
        await asyncio.wait_for(cleanup, CLEANUP_BUDGET_SECS)
        return True
    except TimeoutError:
        logging.warning("sidecar shutdown: cleanup exceeded %.1fs, left to process exit", CLEANUP_BUDGET_SECS)
        return False


async def finish_lifespan(cleanup: Awaitable[None]) -> None:
    """lifespan 收尾：做完清理后起退出看门狗。"""
    await cleanup
    arm_exit_watchdog()


def arm_exit_watchdog() -> bool:
    """lifespan 清理完后调用：宿主要求过退出时，`EXIT_WATCHDOG_SECS` 后进程还在就直接结束。

    只在宿主要求过退出（[`request_exit`]）时生效；返回是否已起看门狗。
    """
    if not _exit_requested:
        return False
    timer = threading.Timer(EXIT_WATCHDOG_SECS, _force_exit)
    timer.daemon = True
    timer.start()
    return True


def _force_exit() -> None:
    logging.warning("sidecar shutdown: still alive %.1fs after cleanup, exiting now", EXIT_WATCHDOG_SECS)
    # 退出前尽力把日志刷出去，刷不了也要退出。
    for flushable in (*logging.getLogger().handlers, sys.stdout, sys.stderr):
        with contextlib.suppress(Exception):
            flushable.flush()
    os._exit(0)
