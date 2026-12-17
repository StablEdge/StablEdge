"""事件循环卡顿看门狗：循环连续卡住超过阈值时，把事件循环线程的调用栈写进日志。

宿主心跳（10 秒一次 ping，连续 3 次没回 pong 就判卡死、杀进程重启，见 docs/events.md §2.4.1）
只知道「卡了」，不知道卡在哪。pong 在事件循环上回，所以循环卡住和心跳超时是同一件事。

做法：事件循环上每 ``BEAT_INTERVAL_SECONDS`` 打一次点，另起一个守护线程看最近一次打点。

- 超过 ``STALL_LOG_SECONDS`` 没打点：记一条 warning，带事件循环线程的调用栈；
- 一直卡着：每隔 ``STALL_REPEAT_SECONDS`` 再记一次（卡点可能在变）；
- 恢复后：记一条至少卡了多久。

只写日志，不参与卡死判定，也不延长宿主的超时。电脑睡眠唤醒后可能误报一次，看日志时间对照即可。
"""

from __future__ import annotations

import asyncio
import logging
import sys
import threading
import time
import traceback
from typing import Final

logger = logging.getLogger(__name__)

BEAT_INTERVAL_SECONDS: Final = 1.0
# 宿主 30 秒判卡死；5 秒起记，被杀前能留下 2～3 份调用栈。
STALL_LOG_SECONDS: Final = 5.0
STALL_REPEAT_SECONDS: Final = 10.0
# 只留最里层这么多帧，够看出卡在哪个调用上，又不会把日志撑大。
STACK_FRAME_LIMIT: Final = 40


class LoopWatchdog:
    def __init__(
        self,
        *,
        beat_interval: float = BEAT_INTERVAL_SECONDS,
        stall_after: float = STALL_LOG_SECONDS,
        repeat_after: float = STALL_REPEAT_SECONDS,
    ) -> None:
        self._beat_interval = beat_interval
        self._stall_after = stall_after
        self._repeat_after = repeat_after
        self._last_beat = time.monotonic()
        self._stop = threading.Event()
        self._beat_task: asyncio.Task[None] | None = None
        self._loop_thread_id = 0

    def start(self) -> None:
        """在事件循环线程上调用。重复调用无效果。"""
        if self._beat_task is not None:
            return
        self._loop_thread_id = threading.get_ident()
        self._last_beat = time.monotonic()
        self._beat_task = asyncio.get_running_loop().create_task(self._beat())
        threading.Thread(target=self._watch, name="sidecar-loop-watchdog", daemon=True).start()

    def stop(self) -> None:
        self._stop.set()
        if self._beat_task is not None:
            self._beat_task.cancel()

    async def _beat(self) -> None:
        while True:
            self._last_beat = time.monotonic()
            await asyncio.sleep(self._beat_interval)

    def _watch(self) -> None:
        reported_at: float | None = None
        longest = 0.0
        while not self._stop.wait(self._beat_interval):
            stalled = time.monotonic() - self._last_beat
            if stalled < self._stall_after:
                if reported_at is not None:
                    logger.warning("event loop recovered; it was blocked for at least %.1fs", longest)
                    reported_at = None
                continue
            longest = stalled
            if reported_at is None or stalled - reported_at >= self._repeat_after:
                reported_at = stalled
                logger.warning(
                    "event loop blocked for %.1fs; loop thread stack (innermost last):\n%s",
                    stalled,
                    self._loop_stack(),
                )

    def _loop_stack(self) -> str:
        frame = sys._current_frames().get(self._loop_thread_id)
        if frame is None:
            return "(loop thread not found)"
        return "".join(traceback.format_stack(frame, limit=STACK_FRAME_LIMIT))
