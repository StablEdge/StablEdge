from __future__ import annotations

import asyncio
import logging
import time

import pytest

from app.ipc.pipe import loop_watchdog
from app.ipc.pipe.loop_watchdog import LoopWatchdog

BEAT = 0.05
STALL = 0.3
BLOCK = 0.8
SETTLE = 0.4


def _block_the_loop_on_purpose() -> None:
    time.sleep(BLOCK)


@pytest.mark.asyncio
async def test_blocked_loop_logs_its_stack_then_recovery(caplog) -> None:
    caplog.set_level(logging.WARNING, logger=loop_watchdog.__name__)
    watchdog = LoopWatchdog(beat_interval=BEAT, stall_after=STALL, repeat_after=BLOCK * 10)
    watchdog.start()
    try:
        await asyncio.sleep(BEAT * 2)
        _block_the_loop_on_purpose()
        await asyncio.sleep(SETTLE)
    finally:
        watchdog.stop()

    messages = [record.getMessage() for record in caplog.records]
    blocked = [m for m in messages if "event loop blocked" in m]
    # 卡了一次只记一份调用栈（重复间隔远大于卡住时长），栈里能看到卡在哪个函数。
    assert len(blocked) == 1
    assert "_block_the_loop_on_purpose" in blocked[0]
    assert any("event loop recovered" in m for m in messages)


@pytest.mark.asyncio
async def test_healthy_loop_logs_nothing(caplog) -> None:
    caplog.set_level(logging.WARNING, logger=loop_watchdog.__name__)
    watchdog = LoopWatchdog(beat_interval=BEAT, stall_after=STALL)
    watchdog.start()
    try:
        await asyncio.sleep(STALL * 2)
    finally:
        watchdog.stop()

    assert not caplog.records
