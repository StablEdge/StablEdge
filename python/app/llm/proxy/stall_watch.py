"""时钟跳变后断开卡住的模型流（0.4.6-2）。

系统睡眠或沙箱暂停恢复后，挂起前的流式连接多半已经死了，但 httpx 要等
``STREAM_READ_TIMEOUT_SEC``（60s）才报读超时。宿主检测到时钟跳变后调
``POST /api/v1/runtime/clock-gap``（``app.api.runtime_routes``），这里给每条正在读的流
记下"已收行数"；宽限 ``CLOCK_GAP_GRACE_SEC`` 后行数没变、仍停在读上的流，就在读的位置抛
``httpx.ReadTimeout``，和 60s 看门狗到点同形，走现有的 ``llm_retry`` 重试，不新增错误码。

不按时钟比较：Linux 的 CLOCK_MONOTONIC 在挂起期间不走，"最后收到字节的时间"跨挂起不可比。
DAB 静默期每 15s 发一次 ping（真实字节），宽限大于这个间隔，正常的长思考不会被误断。

取消只在流停在读上时发出：``Task.cancel`` 落在任务当前的 await 上，也就是这次读；用户同时
按了停止时 ``uncancel()`` 不归零，照常抛 ``CancelledError``。
"""

from __future__ import annotations

import asyncio
import itertools
import logging
import threading
from collections.abc import AsyncIterator

import httpx

from .constants import CLOCK_GAP_GRACE_SEC

logger = logging.getLogger(__name__)

STALL_ERROR_MSG = "model stream stalled across a clock gap"


class StreamWatch:
    """一条流式读取的状态；除快照读 ``lines_seen`` 外只在所属事件循环里读写。"""

    __slots__ = ("lines_seen", "reading", "aborted", "loop", "task")

    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.lines_seen = 0
        self.reading = False
        self.aborted = False
        self.loop = loop
        self.task: asyncio.Task[object] | None = None

    def abort_if_stalled(self, snapshot: int) -> bool:
        """宽限到点时调用（在所属事件循环里）；仍停在读上且一行没多收才取消。"""
        if self.aborted or not self.reading or self.task is None or self.lines_seen != snapshot:
            return False
        self.aborted = True
        self.task.cancel()
        logger.info("clock gap: aborting a model stream stalled after %d lines", snapshot)
        return True


_lock = threading.Lock()
_watches: dict[int, StreamWatch] = {}
_ids = itertools.count(1)


async def watch_lines(source: AsyncIterator[str], request: httpx.Request | None) -> AsyncIterator[str]:
    """包住 ``resp.aiter_lines()``：登记本条流，被判卡住时在读的位置抛 ``httpx.ReadTimeout``。"""
    watch = StreamWatch(asyncio.get_running_loop())
    key = next(_ids)
    with _lock:
        _watches[key] = watch
    try:
        iterator = aiter(source)
        while True:
            watch.task = asyncio.current_task()
            watch.reading = True
            try:
                line = await anext(iterator)
            except StopAsyncIteration:
                return
            except asyncio.CancelledError:
                if watch.aborted and watch.task is not None and watch.task.uncancel() == 0:
                    raise httpx.ReadTimeout(STALL_ERROR_MSG, request=request) from None
                raise
            finally:
                watch.reading = False
            watch.lines_seen += 1
            yield line
    finally:
        with _lock:
            _watches.pop(key, None)


def arm_clock_gap(grace_sec: float = CLOCK_GAP_GRACE_SEC) -> int:
    """记下所有在读的流的行数，``grace_sec`` 后断开没再收到行的；返回登记的流数。"""
    with _lock:
        watches = list(_watches.values())
    for watch in watches:
        snapshot = watch.lines_seen
        watch.loop.call_soon_threadsafe(watch.loop.call_later, grace_sec, watch.abort_if_stalled, snapshot)
    return len(watches)


def active_count() -> int:
    """当前登记的流数（测试与日志用）。"""
    with _lock:
        return len(_watches)
