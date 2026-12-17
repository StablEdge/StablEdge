"""组件启动（与 Me 的约定第 3 条）：所有组件的 start 并发跑，最多等 5 s。

- 按时跑完的：报告进 `ready.components`（默认 `ok: true`）。
- 抛 `PipeError` 的报它的 code；其他异常报 `PIPE_INTERNAL`，堆栈进日志。
- 超时的：先报 `COMPONENT_START_TIMEOUT`，start 继续跑，跑完补发 `note{component.ready}`。
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable
from typing import Any

from .registry import ComponentStart, PipeError
from .spec import E, F, K, M

logger = logging.getLogger(__name__)

Report = dict[str, Any]


def _failed(code: str, message: str) -> Report:
    return {F.OK: False, F.CODE: code, F.MESSAGE: message}


async def _run(name: str, start: ComponentStart) -> Report:
    try:
        report = await start()
    except PipeError as exc:
        return _failed(exc.code, exc.message)
    except Exception:
        logger.exception("pipe component %s failed to start", name)
        return _failed(E.INTERNAL, f"component {name} failed to start; see sidecar log")
    return {F.OK: True, **(report if isinstance(report, dict) else {})}


async def start_components(
    components: dict[str, ComponentStart],
    timeout_s: float,
    send_ctrl: Callable[[dict[str, Any]], None],
) -> tuple[dict[str, Report], set[asyncio.Task[Report]]]:
    """返回 (各组件的报告, 还没跑完的 Task)；调用方持有后者，关停时取消。"""
    if not components:
        return {}, set()
    tasks = {name: asyncio.create_task(_run(name, start)) for name, start in components.items()}
    _, pending = await asyncio.wait(tasks.values(), timeout=timeout_s)
    reports: dict[str, Report] = {}
    for name, task in tasks.items():
        if task not in pending:
            reports[name] = task.result()
            continue
        reports[name] = _failed(E.COMPONENT_START_TIMEOUT, f"component {name} still starting after {timeout_s}s")

        def late(done: asyncio.Task[Report], name: str = name) -> None:
            if done.cancelled():
                return
            params = {F.NAME: name, F.REPORT: done.result()}
            send_ctrl({F.KIND: K.NOTE, F.METHOD: M.COMPONENT_READY, F.PARAMS: params})

        task.add_done_callback(late)
    return reports, pending
