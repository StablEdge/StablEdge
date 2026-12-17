"""时钟跳变后断开卡住的模型流：卡住的按读超时断开，仍在收的不动，用户停止优先。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import HTTPException

from app.api import runtime_routes
from app.api.transport import pipe_scope
from app.llm.proxy import stall_watch
from app.llm.proxy.stall_watch import watch_lines

SHORT_GRACE_SEC = 0.01
LONG_GRACE_SEC = 0.2


async def _source(first: list[str], gate: asyncio.Event) -> AsyncIterator[str]:
    for line in first:
        yield line
    await gate.wait()
    yield "late"


async def _drain(lines: AsyncIterator[str]) -> list[str]:
    return [line async for line in lines]


async def _start_reading(gate: asyncio.Event) -> asyncio.Task[list[str]]:
    task = asyncio.create_task(_drain(watch_lines(_source(["a"], gate), None)))
    # 让任务读完第一行、停在等第二行的读上。
    for _ in range(3):
        await asyncio.sleep(0)
    return task


@pytest.mark.asyncio
async def test_stalled_stream_raises_read_timeout_after_grace() -> None:
    task = await _start_reading(asyncio.Event())
    assert stall_watch.arm_clock_gap(grace_sec=SHORT_GRACE_SEC) == 1
    with pytest.raises(httpx.ReadTimeout, match=stall_watch.STALL_ERROR_MSG):
        await task
    assert stall_watch.active_count() == 0


@pytest.mark.asyncio
async def test_stream_receiving_during_grace_is_left_alone() -> None:
    gate = asyncio.Event()
    task = await _start_reading(gate)
    assert stall_watch.arm_clock_gap(grace_sec=LONG_GRACE_SEC) == 1
    gate.set()
    assert await task == ["a", "late"]
    await asyncio.sleep(LONG_GRACE_SEC)
    assert stall_watch.active_count() == 0


@pytest.mark.asyncio
async def test_user_cancel_wins_over_stall_abort() -> None:
    task = await _start_reading(asyncio.Event())
    watch = next(iter(stall_watch._watches.values()))
    assert watch.abort_if_stalled(watch.lines_seen)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


def _request(internal: bool) -> Any:
    return SimpleNamespace(scope=pipe_scope(internal=internal))


@pytest.mark.asyncio
async def test_route_is_host_internal_only_and_reports_watching() -> None:
    body = runtime_routes.ClockGapRequest(gap_ms=30_000, detected_at_ms=1, source="clock_gap")
    with pytest.raises(HTTPException):
        await runtime_routes.clock_gap(body, _request(internal=False))
    gate = asyncio.Event()
    task = await _start_reading(gate)
    result = await runtime_routes.clock_gap(body, _request(internal=True))
    assert result == {"success": True, "data": {"watching": 1}}
    gate.set()
    assert await task == ["a", "late"]
