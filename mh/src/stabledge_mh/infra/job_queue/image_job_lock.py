"""Per-job mutual exclusion lock used by the async image worker.

The worker grabs a lock right after claiming a Streams message so
two workers reclaiming the same pending entry through ``XAUTOCLAIM``
cannot both start the provider call. The lock is intentionally a
**single-writer best effort** primitive: PG remains the source of
truth for "this job is running", so a missed unlock (worker crash)
only leaks the key until its TTL expires.

The lock uses ``SET NX PX`` with a random token to avoid one worker
accidentally releasing a peer's lock; release is implemented via a
small Lua script that performs the compare-and-delete atomically.
"""

from __future__ import annotations

import logging
import secrets
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Protocol

from stabledge_mh.config.constants import (
    IMAGE_JOB_QUEUE_LOGGER,
    IMAGE_JOB_REDIS_LOCK_PREFIX,
)

logger = logging.getLogger(IMAGE_JOB_QUEUE_LOGGER)

_RELEASE_LUA = """
local key = KEYS[1]
local token = ARGV[1]
if redis.call("GET", key) == token then
  return redis.call("DEL", key)
end
return 0
"""


class ImageJobLockHandle(Protocol):
    """Return value of :meth:`ImageJobLock.acquire`."""

    @property
    def acquired(self) -> bool:
        """True iff the caller now owns the lock."""
        ...

    async def release(self) -> None:
        """Release the lock if owned; idempotent on repeated calls."""
        ...


class ImageJobLock(Protocol):
    """Acquire / release a per-job mutual exclusion lock."""

    async def acquire(
        self,
        *,
        job_id: str,
        ttl_seconds: int,
    ) -> ImageJobLockHandle:
        """Try to acquire the lock for ``job_id``.

        The returned handle's :attr:`acquired` is ``True`` when the
        lock is now owned by the caller; ``False`` means another
        worker holds the key and the caller must skip the job.
        """
        ...

    @asynccontextmanager
    async def guard(
        self,
        *,
        job_id: str,
        ttl_seconds: int,
    ) -> AsyncIterator[ImageJobLockHandle]:
        """Context-manager variant that auto-releases on exit."""
        ...


class _RedisLockHandle:
    """Concrete handle paired with :class:`RedisImageJobLock`."""

    def __init__(
        self,
        *,
        redis_client: Any,
        key: str,
        token: str,
        acquired: bool,
    ) -> None:
        self._redis = redis_client
        self._key = key
        self._token = token
        self._acquired = acquired
        self._released = False

    @property
    def acquired(self) -> bool:
        return self._acquired

    async def release(self) -> None:
        if not self._acquired or self._released:
            return
        try:
            await self._redis.eval(_RELEASE_LUA, 1, self._key, self._token)
        except Exception as exc:  # noqa: BLE001
            # A best-effort release. The TTL guarantees eventual
            # cleanup, so log and move on.
            logger.warning(
                "image_job_lock release failed key=%s error=%s",
                self._key,
                exc,
            )
        self._released = True


class RedisImageJobLock(ImageJobLock):
    """Redis SET NX PX implementation."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> RedisImageJobLock:
        from stabledge_mh.infra.job_queue.image_job_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    def _key(self, job_id: str) -> str:
        return f"{IMAGE_JOB_REDIS_LOCK_PREFIX}:{job_id}"

    async def acquire(
        self,
        *,
        job_id: str,
        ttl_seconds: int,
    ) -> ImageJobLockHandle:
        if ttl_seconds < 1:
            raise ValueError(f"image_job_lock ttl_seconds must be >= 1; got {ttl_seconds}")
        key = self._key(job_id)
        token = secrets.token_hex(16)
        acquired_raw = await self._redis.set(
            name=key,
            value=token,
            ex=ttl_seconds,
            nx=True,
        )
        acquired = bool(acquired_raw)
        return _RedisLockHandle(
            redis_client=self._redis,
            key=key,
            token=token,
            acquired=acquired,
        )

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


__all__ = [
    "ImageJobLock",
    "ImageJobLockHandle",
    "RedisImageJobLock",
]
