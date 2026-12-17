"""Cancel-flag store contract for asynchronous video tasks."""

from __future__ import annotations

from typing import Any, Protocol

from stabledge_mh.config.constants import VIDEO_TASK_CANCEL_FLAG_VALUE, VIDEO_TASK_REDIS_CANCEL_PREFIX


class VideoTaskCancelStore(Protocol):
    """Cancel-flag read / write contract."""

    async def request_cancel(
        self,
        *,
        task_id: str,
        ttl_seconds: int,
    ) -> None:
        """Set the cancel flag for ``task_id`` with a TTL."""
        ...

    async def is_canceled(self, *, task_id: str) -> bool:
        """Return True iff the cancel flag is set."""
        ...

    async def clear(self, *, task_id: str) -> None:
        """Delete the flag after it has been observed."""
        ...


class RedisVideoTaskCancelStore(VideoTaskCancelStore):
    """Redis-backed cancel flag store for video tasks."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> "RedisVideoTaskCancelStore":
        from stabledge_mh.infra.job_queue.video_task_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    def _key(self, task_id: str) -> str:
        return f"{VIDEO_TASK_REDIS_CANCEL_PREFIX}:{task_id}"

    async def request_cancel(
        self,
        *,
        task_id: str,
        ttl_seconds: int,
    ) -> None:
        if ttl_seconds < 1:
            raise ValueError(f"video_task_cancel ttl_seconds must be >= 1; got {ttl_seconds}")
        await self._redis.set(
            name=self._key(task_id),
            value=VIDEO_TASK_CANCEL_FLAG_VALUE,
            ex=ttl_seconds,
        )

    async def is_canceled(self, *, task_id: str) -> bool:
        return await self._redis.get(self._key(task_id)) == VIDEO_TASK_CANCEL_FLAG_VALUE

    async def clear(self, *, task_id: str) -> None:
        await self._redis.delete(self._key(task_id))


__all__ = ["RedisVideoTaskCancelStore", "VideoTaskCancelStore"]
