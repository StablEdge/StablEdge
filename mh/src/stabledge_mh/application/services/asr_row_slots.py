"""Per-row concurrency slots of one ASR model in this process.

The model gate (an ``asyncio.Semaphore`` sized to the sum of all rows) bounds
the model as a whole; :class:`AsrRowSlots` additionally keeps every upstream
row within its own ``max_concurrency`` so the preferred row is not handed
more calls than it allows while the other rows idle.

Everything runs on the event loop; no locking is needed. A task holds at most
one row slot at a time and releases it before asking for another, so waiting
here cannot deadlock.
"""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import Sequence

from stabledge_mh.domain.models.asr_model import AsrUpstreamRow

_MIN_ROW_LIMIT = 1


class AsrRowSlots:
    """Counters per row ``key_id``; a row's limit is fixed when first seen."""

    def __init__(self) -> None:
        self._limits: dict[str, int] = {}
        self._busy: dict[str, int] = {}
        self._waiters: deque[asyncio.Future[None]] = deque()

    def limit_of(self, key_id: str) -> int | None:
        """Fixed limit of a row seen before, else ``None``."""
        return self._limits.get(key_id)

    def busy_of(self, key_id: str) -> int:
        """Calls currently holding a slot of the row."""
        return self._busy.get(key_id, 0)

    async def acquire(self, candidates: Sequence[AsrUpstreamRow]) -> AsrUpstreamRow:
        """First row of ``candidates`` with a free slot, taking that slot.

        Waits while every candidate is full. Cancelling the wait takes nothing.

        :raises ValueError: ``candidates`` is empty (nothing could ever free up).
        """
        if not candidates:
            raise ValueError("no ASR row to acquire")
        while True:
            row = self._take_free(candidates)
            if row is not None:
                return row
            await self._wait_for_release()

    def release(self, key_id: str) -> None:
        """Give back one slot of ``key_id`` and let every waiter look again."""
        busy = self._busy.get(key_id, 0)
        if busy > 0:
            self._busy[key_id] = busy - 1
        waiters, self._waiters = self._waiters, deque()
        for waiter in waiters:
            if not waiter.done():
                waiter.set_result(None)

    def _take_free(self, candidates: Sequence[AsrUpstreamRow]) -> AsrUpstreamRow | None:
        for row in candidates:
            limit = self._limits.setdefault(row.key_id, max(row.concurrency, _MIN_ROW_LIMIT))
            busy = self._busy.get(row.key_id, 0)
            if busy < limit:
                self._busy[row.key_id] = busy + 1
                return row
        return None

    async def _wait_for_release(self) -> None:
        # A woken waiter holds nothing: it re-checks the rows, so being
        # cancelled after the wake-up cannot leak a slot.
        waiter: asyncio.Future[None] = asyncio.get_running_loop().create_future()
        self._waiters.append(waiter)
        try:
            await waiter
        finally:
            if waiter in self._waiters:
                self._waiters.remove(waiter)


__all__ = ["AsrRowSlots"]
