"""In-memory fakes for the video-task async primitives."""

from __future__ import annotations

import asyncio
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator

from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.infra.job_queue.video_task_cancel_store import VideoTaskCancelStore
from stabledge_mh.infra.job_queue.video_task_idempotency_store import (
    VideoTaskIdempotencyStore,
)
from stabledge_mh.infra.job_queue.video_task_lock import (
    VideoTaskLock,
    VideoTaskLockHandle,
)
from stabledge_mh.infra.job_queue.video_task_queue import (
    VideoTaskQueue,
    VideoTaskQueueMessage,
)
from stabledge_mh.infra.job_queue.video_task_status_store import (
    VideoTaskHotStatus,
    VideoTaskStatusStore,
)

_CANCEL_FLAG_VALUE = "1"


def _now_ms() -> int:
    return int(time.time() * 1000)


@dataclass(slots=True)
class _StreamEntry:
    message_id: str
    task_id: str
    trace_id: str
    request_id: str
    enqueued_at_ms: int
    delivered_at_ms: int | None = None


class InMemoryVideoTaskQueue(VideoTaskQueue):
    """FIFO queue with pending-message reclaim semantics."""

    def __init__(self) -> None:
        self._entries: list[_StreamEntry] = []
        self._counter = 0
        self._lock = asyncio.Lock()

    def _allocate_id(self) -> str:
        self._counter += 1
        return f"{_now_ms()}-{self._counter}"

    async def ensure_consumer_group(self) -> None:
        return None

    async def publish(
        self,
        *,
        task_id: str,
        trace_id: str,
        request_id: str,
        enqueued_at_ms: int,
    ) -> str:
        async with self._lock:
            message_id = self._allocate_id()
            self._entries.append(
                _StreamEntry(
                    message_id=message_id,
                    task_id=task_id,
                    trace_id=trace_id,
                    request_id=request_id,
                    enqueued_at_ms=enqueued_at_ms,
                )
            )
            return message_id

    async def consume(
        self,
        *,
        consumer_name: str,
        block_ms: int,
        max_messages: int,
    ) -> list[VideoTaskQueueMessage]:
        del consumer_name, block_ms
        async with self._lock:
            ready: list[VideoTaskQueueMessage] = []
            for entry in self._entries:
                if entry.delivered_at_ms is None:
                    entry.delivered_at_ms = _now_ms()
                    ready.append(_entry_to_message(entry))
                    if len(ready) >= max_messages:
                        break
            return ready

    async def acknowledge(self, *, message_id: str) -> None:
        async with self._lock:
            self._entries = [entry for entry in self._entries if entry.message_id != message_id]

    async def reclaim(
        self,
        *,
        consumer_name: str,
        min_idle_ms: int,
        batch: int,
    ) -> list[VideoTaskQueueMessage]:
        del consumer_name
        now = _now_ms()
        async with self._lock:
            ready: list[VideoTaskQueueMessage] = []
            for entry in self._entries:
                if entry.delivered_at_ms is not None and now - entry.delivered_at_ms >= min_idle_ms:
                    entry.delivered_at_ms = now
                    ready.append(_entry_to_message(entry))
                    if len(ready) >= batch:
                        break
            return ready


def _entry_to_message(entry: _StreamEntry) -> VideoTaskQueueMessage:
    return VideoTaskQueueMessage(
        message_id=entry.message_id,
        task_id=entry.task_id,
        trace_id=entry.trace_id,
        request_id=entry.request_id,
        enqueued_at_ms=entry.enqueued_at_ms,
    )


@dataclass(slots=True)
class _StatusEntry:
    status: VideoTaskStatusEnum
    updated_at_ms: int
    expires_at: float
    error_code: str | None
    attempt_count: int | None


class InMemoryVideoTaskStatusStore(VideoTaskStatusStore):
    """TTL-backed in-memory hot status store."""

    def __init__(self) -> None:
        self._entries: dict[str, _StatusEntry] = {}
        self._lock = asyncio.Lock()

    async def set_status(
        self,
        *,
        task_id: str,
        status: VideoTaskStatusEnum,
        updated_at_ms: int,
        ttl_seconds: int,
        error_code: str | None = None,
        attempt_count: int | None = None,
    ) -> None:
        if ttl_seconds < 1:
            raise ValueError(f"video_task_status ttl_seconds must be >= 1; got {ttl_seconds}")
        async with self._lock:
            self._entries[task_id] = _StatusEntry(
                status=status,
                updated_at_ms=updated_at_ms,
                expires_at=time.time() + ttl_seconds,
                error_code=error_code,
                attempt_count=attempt_count,
            )

    async def get_status(self, *, task_id: str) -> VideoTaskHotStatus | None:
        async with self._lock:
            entry = self._entries.get(task_id)
            if entry is None:
                return None
            if entry.expires_at <= time.time():
                del self._entries[task_id]
                return None
            return VideoTaskHotStatus(
                task_id=task_id,
                status=entry.status,
                updated_at_ms=entry.updated_at_ms,
                error_code=entry.error_code,
                attempt_count=entry.attempt_count,
            )

    async def delete(self, *, task_id: str) -> None:
        async with self._lock:
            self._entries.pop(task_id, None)


@dataclass(slots=True)
class _CancelEntry:
    value: str
    expires_at: float


class InMemoryVideoTaskCancelStore(VideoTaskCancelStore):
    """TTL-backed cancel flag store."""

    def __init__(self) -> None:
        self._entries: dict[str, _CancelEntry] = {}
        self._lock = asyncio.Lock()

    async def request_cancel(self, *, task_id: str, ttl_seconds: int) -> None:
        if ttl_seconds < 1:
            raise ValueError(f"video_task_cancel ttl_seconds must be >= 1; got {ttl_seconds}")
        async with self._lock:
            self._entries[task_id] = _CancelEntry(
                value=_CANCEL_FLAG_VALUE,
                expires_at=time.time() + ttl_seconds,
            )

    async def is_canceled(self, *, task_id: str) -> bool:
        async with self._lock:
            entry = self._entries.get(task_id)
            if entry is None:
                return False
            if entry.expires_at <= time.time():
                del self._entries[task_id]
                return False
            return entry.value == _CANCEL_FLAG_VALUE

    async def clear(self, *, task_id: str) -> None:
        async with self._lock:
            self._entries.pop(task_id, None)


@dataclass(slots=True)
class _IdempotencyEntry:
    task_id: str
    expires_at: float


class InMemoryVideoTaskIdempotencyStore(VideoTaskIdempotencyStore):
    """TTL-backed idempotency map."""

    def __init__(self) -> None:
        self._entries: dict[tuple[str, str], _IdempotencyEntry] = {}
        self._lock = asyncio.Lock()

    async def get_task_id(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
    ) -> str | None:
        if not idempotency_key:
            return None
        async with self._lock:
            key = (caller_service, idempotency_key)
            entry = self._entries.get(key)
            if entry is None:
                return None
            if entry.expires_at <= time.time():
                del self._entries[key]
                return None
            return entry.task_id

    async def remember(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
        task_id: str,
        ttl_seconds: int,
    ) -> None:
        if not idempotency_key:
            return
        if ttl_seconds < 1:
            raise ValueError(f"video_task_idempotency ttl_seconds must be >= 1; got {ttl_seconds}")
        async with self._lock:
            self._entries[(caller_service, idempotency_key)] = _IdempotencyEntry(
                task_id=task_id,
                expires_at=time.time() + ttl_seconds,
            )


class _InMemoryVideoTaskLockHandle(VideoTaskLockHandle):
    def __init__(self, *, owner: "InMemoryVideoTaskLock", task_id: str, acquired: bool) -> None:
        self._owner = owner
        self._task_id = task_id
        self._acquired = acquired
        self._released = False

    @property
    def acquired(self) -> bool:
        return self._acquired

    async def release(self) -> None:
        if not self._acquired or self._released:
            return
        await self._owner._release(self._task_id)
        self._released = True


class InMemoryVideoTaskLock(VideoTaskLock):
    """Mutex map indexed by ``task_id``."""

    def __init__(self) -> None:
        self._held: dict[str, float] = {}
        self._lock = asyncio.Lock()

    async def acquire(
        self,
        *,
        task_id: str,
        ttl_seconds: int,
    ) -> VideoTaskLockHandle:
        if ttl_seconds < 1:
            raise ValueError(f"video_task_lock ttl_seconds must be >= 1; got {ttl_seconds}")
        async with self._lock:
            self._expire_if_due(task_id)
            if task_id in self._held:
                return _InMemoryVideoTaskLockHandle(owner=self, task_id=task_id, acquired=False)
            self._held[task_id] = time.time() + ttl_seconds
            return _InMemoryVideoTaskLockHandle(owner=self, task_id=task_id, acquired=True)

    def _expire_if_due(self, task_id: str) -> None:
        expires_at = self._held.get(task_id)
        if expires_at is not None and expires_at <= time.time():
            del self._held[task_id]

    async def _release(self, task_id: str) -> None:
        async with self._lock:
            self._held.pop(task_id, None)

    @asynccontextmanager
    async def guard(
        self,
        *,
        task_id: str,
        ttl_seconds: int,
    ) -> AsyncIterator[VideoTaskLockHandle]:
        handle = await self.acquire(task_id=task_id, ttl_seconds=ttl_seconds)
        try:
            yield handle
        finally:
            await handle.release()


__all__ = [
    "InMemoryVideoTaskCancelStore",
    "InMemoryVideoTaskIdempotencyStore",
    "InMemoryVideoTaskLock",
    "InMemoryVideoTaskQueue",
    "InMemoryVideoTaskStatusStore",
]
