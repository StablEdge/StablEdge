"""Idle heartbeat injection for the sidecar->host->frontend SSE stream (P0-B).

During a long byte-silent phase (model thinking / long tool execution) LangGraph
emits no events, so without a keepalive the host / frontend connection has no
liveness signal. This module wraps the SSE frame generator and injects a
``ping`` frame whenever ``interval_seconds`` elapses with no frame.

A background task pumps the wrapped generator into a single-slot queue and the
consumer only times out on ``queue.get()`` — the wrapped generator's
``__anext__`` is never cancelled by the heartbeat timer (which would otherwise
close it mid-stream). It is cancelled only when the consumer stops (client
disconnect), via the ``finally`` cleanup, preserving the existing cancel path.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterable, AsyncIterator

from .sse import SSE, sse_frame

logger = logging.getLogger(__name__)

# Frontend keepalive interval. Must stay well below any downstream idle timeout
# and is independent of the upstream (DAB) heartbeat. Single source for this
# feature's interval (zero-magic-value / §1.2).
FRONTEND_HEARTBEAT_SEC = 15.0

_HEARTBEAT: object = object()
_DONE: object = object()


async def with_heartbeat(
    source: AsyncIterable[str],
    *,
    interval_seconds: float = FRONTEND_HEARTBEAT_SEC,
) -> AsyncIterator[str]:
    """Relay SSE frames from *source*, injecting a ``ping`` frame when idle."""
    queue: asyncio.Queue[tuple[bool, object]] = asyncio.Queue(maxsize=1)
    pump_error: list[BaseException] = []

    async def _pump() -> None:
        try:
            async for frame in source:
                await queue.put((False, frame))
        except BaseException as exc:  # noqa: BLE001 - relayed to the consumer below
            pump_error.append(exc)
        finally:
            await queue.put((True, _DONE))

    pump_task = asyncio.create_task(_pump())
    heartbeats = 0
    try:
        while True:
            try:
                is_done, item = await asyncio.wait_for(queue.get(), timeout=interval_seconds)
            except TimeoutError:
                heartbeats += 1
                yield sse_frame(SSE.PING)
                continue
            if is_done:
                break
            yield item  # type: ignore[misc]  # str frame when not done
        if pump_error:
            raise pump_error[0]
    finally:
        # 一次性摘要（可观测）：本条流注入的保活心跳数。
        logger.info("agent stream heartbeat summary heartbeats_injected=%s", heartbeats)
        pump_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await pump_task


__all__ = ["FRONTEND_HEARTBEAT_SEC", "with_heartbeat"]
