"""本地诊断库（``llm_usage.db`` / ``llm_audit.db``）的串行后台读写。

这些库用同步 ``sqlite3``，写入含建表、插入和截尾，直接在事件循环线程里执行
会卡住所有并发流。这里用单线程执行器排队：

- 有运行中的事件循环时写入入队即返回，单线程保证 FIFO 且不互相抢 SQLite 锁；
- 没有事件循环时（同步调用方、单测）就地执行，行为与原来一致；
- 读操作经 :func:`run_read` 进同一队列，排在已入队的写入之后，不会读到旧数据。

调用方必须在入队前算好路径与行数据：``config.user_root`` 和用量分段等
contextvar 只在调用线程上是正确的。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import TypeVar

logger = logging.getLogger(__name__)

T = TypeVar("T")

_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="diag-db")


def _run_logged(fn: Callable[[], None], label: str) -> None:
    try:
        fn()
    except Exception:
        logger.debug("Failed to write %s", label, exc_info=True)


def run_write(fn: Callable[[], None], *, label: str) -> None:
    """执行一次诊断库写入；异常只记 debug，绝不外抛。"""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        _run_logged(fn, label)
        return
    _executor.submit(_run_logged, fn, label)


async def run_read(fn: Callable[[], T]) -> T:
    """在写入队列之后执行一次读取。"""
    return await asyncio.get_running_loop().run_in_executor(_executor, fn)
