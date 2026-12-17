"""Per-task mutual exclusion lock contract for async video workers."""

from __future__ import annotations

import logging
import secrets
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Protocol

from stabledge_mh.config.constants import VIDEO_TASK_QUEUE_LOGGER, VIDEO_TASK_REDIS_LOCK_PREFIX

logger = logging.getLogger(VIDEO_TASK_QUEUE_LOGGER)

_RELEASE_LUA = """
local key = KEYS[1]
local token = ARGV[1]
if redis.call("GET", key) == token then
  return redis.call("DEL", key)
end
return 0
"""


class VideoTaskLockHandle(Protocol):
    """Return value of :meth:`VideoTaskLock.acquire`."""

    @property
    def acquired(self) -> bool:
        """True iff the caller now owns the lock."""
        ...

    async def release(self) -> None:
        """Release the lock if owned; idempotent on repeated calls."""
        ...


class VideoTaskLock(Protocol):
    """Acquire / release a per-task mutual exclusion lock."""

    async def acquire(
        self,
        *,
        task_id: str,
        ttl_seconds: int,
    ) -> VideoTaskLockHandle:
        """Try to acquire the lock for ``task_id``."""
        ...

    @asynccontextmanager
    async def guard(
        self,
        *,
        task_id: str,
        ttl_seconds: int,
    ) -> AsyncIterator[VideoTaskLockHandle]:
        """Context-manager variant that auto-releases on exit."""
        ...


class _RedisVideoTaskLockHandle:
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
            logger.warning("video_task_lock release failed key=%s error=%s", self._key, exc)
        self._released = True


class RedisVideoTaskLock(VideoTaskLock):
    """Redis SET NX EX implementation for video task worker locks."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> "RedisVideoTaskLock":
        from stabledge_mh.infra.job_queue.video_task_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    def _key(self, task_id: str) -> str:
        return f"{VIDEO_TASK_REDIS_LOCK_PREFIX}:{task_id}"

    async def acquire(
        self,
        *,
        task_id: str,
        ttl_seconds: int,
    ) -> VideoTaskLockHandle:
        if ttl_seconds < 1:
            raise ValueError(f"video_task_lock ttl_seconds must be >= 1; got {ttl_seconds}")
        key = self._key(task_id)
        token = secrets.token_hex(16)
        acquired_raw = await self._redis.set(
            name=key,
            value=token,
            ex=ttl_seconds,
            nx=True,
        )
        return _RedisVideoTaskLockHandle(
            redis_client=self._redis,
            key=key,
            token=token,
            acquired=bool(acquired_raw),
        )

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


__all__ = ["RedisVideoTaskLock", "VideoTaskLock", "VideoTaskLockHandle"]
