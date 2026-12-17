"""runtime 测试的统一时限（维护者 11-30：引擎测试再卡住要直接报失败，不能挂住整轮全量）。

引擎、适配层和差分用例里每个可能等不到头的 ``await`` 都经 ``bounded``；到时取消被等的协程并抛 ``TimeoutError``，
异常链里带着卡住时所在的帧。差分场景整段跑一遍另有 ``parity.RUN_TIMEOUT_SECONDS``，超时先用 ``dump_tasks``
把所有 task 的 await 链落盘再取消——取消后的清理本身也可能卡住（shield 住的收尾），那时只剩这份落盘可看。
"""

from __future__ import annotations

import asyncio
import os
import tempfile
from collections.abc import Awaitable
from pathlib import Path
from typing import Any, Final, TypeVar

_T = TypeVar("_T")

TEST_TIMEOUT_SECONDS: Final = 30
#: 卡住时任务栈的落盘目录；不设则用系统临时目录。
DUMP_DIR_ENV: Final = "SE_TEST_HANG_DUMP_DIR"
#: await 链最多展开的层数（防环）。
_MAX_CHAIN: Final = 64


async def bounded(awaitable: Awaitable[_T], seconds: float = TEST_TIMEOUT_SECONDS) -> _T:
    async with asyncio.timeout(seconds):
        return await awaitable


def _await_chain(task: asyncio.Task[Any]) -> list[str]:
    """顺着 cr_await / ag_await / gi_yieldfrom 展开 task 当前挂起的整条 await 链（print_stack 只给最外层一帧）。"""
    rows: list[str] = []
    node: Any = task.get_coro()
    while node is not None and len(rows) < _MAX_CHAIN:
        frame = getattr(node, "cr_frame", None) or getattr(node, "ag_frame", None) or getattr(node, "gi_frame", None)
        if frame is not None:
            rows.append(f"  {frame.f_code.co_filename}:{frame.f_lineno} {frame.f_code.co_qualname}")
        elif not hasattr(node, "cr_await"):
            rows.append(f"  <{type(node).__name__}> {node!r}"[:300])
        node = getattr(node, "cr_await", None) or getattr(node, "ag_await", None) or getattr(node, "gi_yieldfrom", None)
    return rows


def dump_tasks(label: str) -> Path:
    """把当前事件循环里所有未完成 task 的 await 链写进文件并返回路径。"""
    lines = [f"# {label}"]
    for task in sorted(asyncio.all_tasks(), key=lambda t: t.get_name()):
        if task.done():
            continue
        lines.append(f"Task {task.get_name()} cancelling={task.cancelling()}")
        lines.extend(_await_chain(task))
    directory = Path(os.environ.get(DUMP_DIR_ENV) or tempfile.gettempdir())
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"hang-{''.join(c if c.isalnum() or c in '-_' else '_' for c in label)}.txt"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path
