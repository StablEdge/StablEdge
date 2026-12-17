"""In-memory fakes for the image-job Redis primitives.

These doubles let unit / integration tests drive the application
service and worker through the same protocols the production
``Redis*`` classes implement, without spinning up a Redis container.
The doubles mimic only the behaviour the public protocols rely on:

* TTLs are tracked via wall-clock and pruned on read.
* The queue serves messages in FIFO order; ``reclaim`` returns
  pending messages older than the configured idle window.
* The lock is mutex-style; ``acquire`` either takes ownership or
  reports ``acquired=False`` like the Redis variant.
* The cancel and idempotency stores expose the same setter / getter
  contract.

Production never imports these fakes; the composition root branches
on the Redis URL setting.
"""

from __future__ import annotations

import asyncio
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator

from stabledge_mh.config.constants import (
    IMAGE_JOB_CANCEL_FLAG_VALUE,
    IMAGE_JOB_STREAM_FIELD_ENQUEUED_AT_MS,
    IMAGE_JOB_STREAM_FIELD_JOB_ID,
    IMAGE_JOB_STREAM_FIELD_TRACE_ID,
)
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum
from stabledge_mh.infra.job_queue.image_job_cancel_store import ImageJobCancelStore
from stabledge_mh.infra.job_queue.image_job_idempotency_store import (
    ImageJobIdempotencyStore,
)
from stabledge_mh.infra.job_queue.image_job_lock import (
    ImageJobLock,
    ImageJobLockHandle,
)
from stabledge_mh.infra.job_queue.image_job_queue import (
    ImageJobQueue,
    ImageJobQueueMessage,
)
from stabledge_mh.infra.job_queue.image_job_status_store import (
    ImageJobHotStatus,
    ImageJobStatusStore,
)


def _now_ms() -> int:
    return int(time.time() * 1000)


@dataclass(slots=True)
class _StreamEntry:
    message_id: str
    fields: dict[str, str]
    delivered_at_ms: int | None = None


class InMemoryImageJobQueue(ImageJobQueue):
    """FIFO queue with at-most-once delivery until ``acknowledge``."""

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
        job_id: str,
        trace_id: str,
        enqueued_at_ms: int,
    ) -> str:
        async with self._lock:
            message_id = self._allocate_id()
            fields = {
                IMAGE_JOB_STREAM_FIELD_JOB_ID: job_id,
                IMAGE_JOB_STREAM_FIELD_TRACE_ID: trace_id,
                IMAGE_JOB_STREAM_FIELD_ENQUEUED_AT_MS: str(enqueued_at_ms),
            }
            self._entries.append(_StreamEntry(message_id=message_id, fields=fields))
        return message_id

    async def consume(
        self,
        *,
        consumer_name: str,
        block_ms: int,
        max_messages: int,
    ) -> list[ImageJobQueueMessage]:
        del consumer_name, block_ms
        async with self._lock:
            ready: list[ImageJobQueueMessage] = []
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
    ) -> list[ImageJobQueueMessage]:
        del consumer_name
        now = _now_ms()
        async with self._lock:
            ready: list[ImageJobQueueMessage] = []
            for entry in self._entries:
                if entry.delivered_at_ms is not None and now - entry.delivered_at_ms >= min_idle_ms:
                    entry.delivered_at_ms = now
                    ready.append(_entry_to_message(entry))
                    if len(ready) >= batch:
                        break
            return ready


def _entry_to_message(entry: _StreamEntry) -> ImageJobQueueMessage:
    fields = entry.fields
    try:
        enqueued_at_ms = int(fields.get(IMAGE_JOB_STREAM_FIELD_ENQUEUED_AT_MS, "0"))
    except (TypeError, ValueError):
        enqueued_at_ms = 0
    return ImageJobQueueMessage(
        message_id=entry.message_id,
        job_id=fields[IMAGE_JOB_STREAM_FIELD_JOB_ID],
        trace_id=fields.get(IMAGE_JOB_STREAM_FIELD_TRACE_ID, ""),
        enqueued_at_ms=enqueued_at_ms,
    )


class _InMemoryLockHandle(ImageJobLockHandle):
    def __init__(self, *, owner: "InMemoryImageJobLock", job_id: str, acquired: bool):
        self._owner = owner
        self._job_id = job_id
        self._acquired = acquired
        self._released = False

    @property
    def acquired(self) -> bool:
        return self._acquired

    async def release(self) -> None:
        if not self._acquired or self._released:
            return
        await self._owner._release(self._job_id)
        self._released = True


class InMemoryImageJobLock(ImageJobLock):
    """Mutex map indexed by ``job_id``."""

    def __init__(self) -> None:
        self._held: dict[str, float] = {}
        self._lock = asyncio.Lock()

    async def acquire(
        self,
        *,
        job_id: str,
        ttl_seconds: int,
    ) -> ImageJobLockHandle:
        if ttl_seconds < 1:
            raise ValueError(f"image_job_lock ttl_seconds must be >= 1; got {ttl_seconds}")
        async with self._lock:
            self._expire_if_due(job_id)
            if job_id in self._held:
                return _InMemoryLockHandle(owner=self, job_id=job_id, acquired=False)
            self._held[job_id] = time.time() + ttl_seconds
        return _InMemoryLockHandle(owner=self, job_id=job_id, acquired=True)

    def _expire_if_due(self, job_id: str) -> None:
        expires_at = self._held.get(job_id)
        if expires_at is not None and expires_at <= time.time():
            del self._held[job_id]

    async def _release(self, job_id: str) -> None:
        async with self._lock:
            self._held.pop(job_id, None)

    @asynccontextmanager
    async def guard(
        self,
        *,
        job_id: str,
        ttl_seconds: int,
    ) -> AsyncIterator[ImageJobLockHandle]:
        handle = await self.acquire(job_id=job_id, ttl_seconds=ttl_seconds)
        try:
            yield handle
        finally:
            await handle.release()


@dataclass(slots=True)
class _StatusEntry:
    status: ImageJobStatusEnum
    updated_at_ms: int
    expires_at: float
    error_code: str | None
    attempt_no: int | None


class InMemoryImageJobStatusStore(ImageJobStatusStore):
    def __init__(self) -> None:
        self._entries: dict[str, _StatusEntry] = {}
        self._lock = asyncio.Lock()

    async def set_status(
        self,
        *,
        job_id: str,
        status: ImageJobStatusEnum,
        updated_at_ms: int,
        ttl_seconds: int,
        error_code: str | None = None,
        attempt_no: int | None = None,
    ) -> None:
        if ttl_seconds < 1:
            raise ValueError(f"image_job_status ttl_seconds must be >= 1; got {ttl_seconds}")
        async with self._lock:
            self._entries[job_id] = _StatusEntry(
                status=status,
                updated_at_ms=updated_at_ms,
                expires_at=time.time() + ttl_seconds,
                error_code=error_code,
                attempt_no=attempt_no,
            )

    async def get_status(self, *, job_id: str) -> ImageJobHotStatus | None:
        async with self._lock:
            entry = self._entries.get(job_id)
            if entry is None:
                return None
            if entry.expires_at <= time.time():
                del self._entries[job_id]
                return None
            return ImageJobHotStatus(
                job_id=job_id,
                status=entry.status,
                updated_at_ms=entry.updated_at_ms,
                error_code=entry.error_code,
                attempt_no=entry.attempt_no,
            )

    async def delete(self, *, job_id: str) -> None:
        async with self._lock:
            self._entries.pop(job_id, None)


@dataclass(slots=True)
class _CancelEntry:
    value: str
    expires_at: float


class InMemoryImageJobCancelStore(ImageJobCancelStore):
    def __init__(self) -> None:
        self._entries: dict[str, _CancelEntry] = {}
        self._lock = asyncio.Lock()

    async def request_cancel(self, *, job_id: str, ttl_seconds: int) -> None:
        if ttl_seconds < 1:
            raise ValueError(f"image_job_cancel ttl_seconds must be >= 1; got {ttl_seconds}")
        async with self._lock:
            self._entries[job_id] = _CancelEntry(
                value=IMAGE_JOB_CANCEL_FLAG_VALUE,
                expires_at=time.time() + ttl_seconds,
            )

    async def is_canceled(self, *, job_id: str) -> bool:
        async with self._lock:
            entry = self._entries.get(job_id)
            if entry is None:
                return False
            if entry.expires_at <= time.time():
                del self._entries[job_id]
                return False
            return entry.value == IMAGE_JOB_CANCEL_FLAG_VALUE

    async def clear(self, *, job_id: str) -> None:
        async with self._lock:
            self._entries.pop(job_id, None)


@dataclass(slots=True)
class _IdempotencyEntry:
    job_id: str
    expires_at: float


class InMemoryImageJobIdempotencyStore(ImageJobIdempotencyStore):
    def __init__(self) -> None:
        self._entries: dict[tuple[str, str], _IdempotencyEntry] = {}
        self._lock = asyncio.Lock()

    async def get_job_id(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
    ) -> str | None:
        if not idempotency_key:
            return None
        async with self._lock:
            entry = self._entries.get((caller_service, idempotency_key))
            if entry is None:
                return None
            if entry.expires_at <= time.time():
                del self._entries[(caller_service, idempotency_key)]
                return None
            return entry.job_id

    async def remember(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
        job_id: str,
        ttl_seconds: int,
    ) -> None:
        if not idempotency_key:
            return
        if ttl_seconds < 1:
            raise ValueError(f"image_job_idempotency ttl_seconds must be >= 1; got {ttl_seconds}")
        async with self._lock:
            self._entries[(caller_service, idempotency_key)] = _IdempotencyEntry(
                job_id=job_id,
                expires_at=time.time() + ttl_seconds,
            )


__all__ = [
    "InMemoryImageJobCancelStore",
    "InMemoryImageJobIdempotencyStore",
    "InMemoryImageJobLock",
    "InMemoryImageJobQueue",
    "InMemoryImageJobStatusStore",
]
