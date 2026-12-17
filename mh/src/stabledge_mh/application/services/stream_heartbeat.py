"""Idle heartbeat injection for SSE relay streams (long-task fix, P0-B).

Wrapping an upstream async iterator's ``__anext__()`` directly in
``asyncio.wait_for`` is unsafe: on timeout ``wait_for`` cancels the awaited
coroutine, which throws ``CancelledError`` into the upstream async generator and
closes it — silently truncating the stream. Instead a background task pumps the
upstream into a single-slot queue and the consumer only times out on
``queue.get()``. The upstream iteration is therefore never cancelled by the
heartbeat timer; it is cancelled only when the consumer stops (client disconnect
/ outer error), via the ``finally`` cleanup below.

The wrapper yields the upstream items verbatim and yields :data:`HEARTBEAT`
(a sentinel) whenever ``interval_seconds`` elapses with no upstream item. The
caller decides what wire frame a heartbeat maps to.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import AsyncIterable, AsyncIterator
from typing import TypeVar

T = TypeVar("T")

# Sentinel yielded on each idle interval. The caller emits its own ping frame.
HEARTBEAT: object = object()

# Internal sentinel marking upstream exhaustion inside the relay queue.
_DONE: object = object()


async def iter_with_heartbeat(
    source: AsyncIterable[T],
    *,
    interval_seconds: float,
) -> AsyncIterator[object]:
    """Yield items from *source*, plus :data:`HEARTBEAT` on each idle interval.

    Upstream exceptions are re-raised after the queue drains, preserving the
    original error so callers' ``finally`` (e.g. usage settlement) still runs.
    """
    queue: asyncio.Queue[tuple[bool, object]] = asyncio.Queue(maxsize=1)
    pump_error: list[BaseException] = []

    async def _pump() -> None:
        try:
            async for item in source:
                await queue.put((False, item))
        except BaseException as exc:  # noqa: BLE001 - relayed to the consumer below
            pump_error.append(exc)
        finally:
            await queue.put((True, _DONE))

    pump_task = asyncio.create_task(_pump())
    try:
        while True:
            try:
                is_done, item = await asyncio.wait_for(queue.get(), timeout=interval_seconds)
            except TimeoutError:
                yield HEARTBEAT
                continue
            if is_done:
                break
            yield item
        if pump_error:
            raise pump_error[0]
    finally:
        pump_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await pump_task


__all__ = ["HEARTBEAT", "iter_with_heartbeat"]
