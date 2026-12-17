"""Cancel-flag store for asynchronous image jobs.

The cancel endpoint cannot terminate an in-flight provider call
(HTTPX disconnects do not abort an OpenAI / Vertex / Volcengine
request that has already left the wire). Instead, the API sets a
short-lived Redis flag and the worker reads it between safe
checkpoints to decide whether to abandon the result before the
billing write.

The flag is intentionally a single string sentinel rather than a
JSON document: cancellation is a yes / no signal, and keeping the
payload minimal avoids ambiguity during reads.
"""

from __future__ import annotations

from typing import Any, Protocol

from stabledge_mh.config.constants import (
    IMAGE_JOB_CANCEL_FLAG_VALUE,
    IMAGE_JOB_REDIS_CANCEL_PREFIX,
)


class ImageJobCancelStore(Protocol):
    """Cancel-flag read / write contract."""

    async def request_cancel(
        self,
        *,
        job_id: str,
        ttl_seconds: int,
    ) -> None:
        """Set the cancel flag for ``job_id`` with a TTL."""
        ...

    async def is_canceled(self, *, job_id: str) -> bool:
        """Return True iff the cancel flag is set."""
        ...

    async def clear(self, *, job_id: str) -> None:
        """Delete the flag (used when a worker observes the cancel)."""
        ...


class RedisImageJobCancelStore(ImageJobCancelStore):
    """Redis SET PX EX implementation."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> RedisImageJobCancelStore:
        from stabledge_mh.infra.job_queue.image_job_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    def _key(self, job_id: str) -> str:
        return f"{IMAGE_JOB_REDIS_CANCEL_PREFIX}:{job_id}"

    async def request_cancel(
        self,
        *,
        job_id: str,
        ttl_seconds: int,
    ) -> None:
        if ttl_seconds < 1:
            raise ValueError(f"image_job_cancel ttl_seconds must be >= 1; got {ttl_seconds}")
        await self._redis.set(
            name=self._key(job_id),
            value=IMAGE_JOB_CANCEL_FLAG_VALUE,
            ex=ttl_seconds,
        )

    async def is_canceled(self, *, job_id: str) -> bool:
        raw = await self._redis.get(self._key(job_id))
        return raw == IMAGE_JOB_CANCEL_FLAG_VALUE

    async def clear(self, *, job_id: str) -> None:
        await self._redis.delete(self._key(job_id))


__all__ = [
    "ImageJobCancelStore",
    "RedisImageJobCancelStore",
]
