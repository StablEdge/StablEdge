"""In-memory task queues of the Me core whose ``consume`` waits for a publish.

The server's in-memory queues (tests) return at once when empty; the core's
in-process workers would spin on them. These subclasses keep every queue
semantic and only honour ``block_ms``: an empty ``consume`` waits until the
next ``publish`` or the timeout.
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import TypeVar

from stabledge_mh.infra.job_queue import ImageJobQueueMessage, VideoTaskQueueMessage
from stabledge_mh.infra.job_queue.in_memory_image_job_infra import InMemoryImageJobQueue
from stabledge_mh.infra.job_queue.in_memory_video_task_infra import InMemoryVideoTaskQueue

M = TypeVar("M")


async def _read_or_wait(
    read: Callable[[], Awaitable[list[M]]], published: asyncio.Event, block_ms: int
) -> list[M]:
    ready = await read()
    if ready or block_ms <= 0:
        return ready
    published.clear()
    # A publish between the first read and ``clear`` would be missed: read again.
    ready = await read()
    if ready:
        return ready
    try:
        await asyncio.wait_for(published.wait(), block_ms / 1000)
    except TimeoutError:
        return []
    return await read()


class LiteImageJobQueue(InMemoryImageJobQueue):
    def __init__(self) -> None:
        super().__init__()
        self._published = asyncio.Event()

    async def publish(self, *, job_id: str, trace_id: str, enqueued_at_ms: int) -> str:
        message_id = await super().publish(
            job_id=job_id, trace_id=trace_id, enqueued_at_ms=enqueued_at_ms
        )
        self._published.set()
        return message_id

    async def consume(
        self, *, consumer_name: str, block_ms: int, max_messages: int
    ) -> list[ImageJobQueueMessage]:
        async def read() -> list[ImageJobQueueMessage]:
            return await super(LiteImageJobQueue, self).consume(
                consumer_name=consumer_name, block_ms=0, max_messages=max_messages
            )

        return await _read_or_wait(read, self._published, block_ms)


class LiteVideoTaskQueue(InMemoryVideoTaskQueue):
    def __init__(self) -> None:
        super().__init__()
        self._published = asyncio.Event()

    async def publish(
        self, *, task_id: str, trace_id: str, request_id: str, enqueued_at_ms: int
    ) -> str:
        message_id = await super().publish(
            task_id=task_id,
            trace_id=trace_id,
            request_id=request_id,
            enqueued_at_ms=enqueued_at_ms,
        )
        self._published.set()
        return message_id

    async def consume(
        self, *, consumer_name: str, block_ms: int, max_messages: int
    ) -> list[VideoTaskQueueMessage]:
        async def read() -> list[VideoTaskQueueMessage]:
            return await super(LiteVideoTaskQueue, self).consume(
                consumer_name=consumer_name, block_ms=0, max_messages=max_messages
            )

        return await _read_or_wait(read, self._published, block_ms)


class ModelGate:
    """One semaphore per model; a changed limit applies to tasks started afterwards."""

    def __init__(self, limit_for: Callable[[str], int]) -> None:
        self._limit_for = limit_for
        self._gates: dict[str, tuple[int, asyncio.Semaphore]] = {}

    def semaphore(self, model_id: str) -> asyncio.Semaphore:
        limit = max(1, int(self._limit_for(model_id)))
        current = self._gates.get(model_id)
        if current is None or current[0] != limit:
            current = (limit, asyncio.Semaphore(limit))
            self._gates[model_id] = current
        return current[1]


__all__ = ["LiteImageJobQueue", "LiteVideoTaskQueue", "ModelGate"]
