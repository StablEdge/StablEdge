"""Hot-status cache for asynchronous image jobs.

The status endpoint receives many more polls than write events, so
the production deployment cannot afford to hit PG on every call.
The hot-status store mirrors the lifecycle fields a poller cares
about as a Redis hash with a configurable TTL; PG remains the
source of truth, the cache is purely an optimisation.

The store is strictly write-through: every state transition writes
both PG and Redis. Cache misses fall back to PG via the
application service. Because the hash holds at most ~6 fields per
job, an entire snapshot fits comfortably in one network round
trip and does not need pagination.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Protocol

from stabledge_mh.config.constants import (
    IMAGE_JOB_HOT_STATUS_FIELD_ATTEMPT_NO,
    IMAGE_JOB_HOT_STATUS_FIELD_ERROR_CODE,
    IMAGE_JOB_HOT_STATUS_FIELD_STATUS,
    IMAGE_JOB_HOT_STATUS_FIELD_UPDATED_AT_MS,
    IMAGE_JOB_QUEUE_LOGGER,
    IMAGE_JOB_REDIS_STATUS_PREFIX,
)
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum

logger = logging.getLogger(IMAGE_JOB_QUEUE_LOGGER)


@dataclass(slots=True, frozen=True)
class ImageJobHotStatus:
    """Cached lifecycle slice surfaced to the status endpoint."""

    job_id: str
    status: ImageJobStatusEnum
    updated_at_ms: int
    error_code: str | None = None
    attempt_no: int | None = None


class ImageJobStatusStore(Protocol):
    """Read / write contract for the hot status cache."""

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
        """Write the latest status snapshot to the cache."""
        ...

    async def get_status(self, *, job_id: str) -> ImageJobHotStatus | None:
        """Read the cached snapshot. Returns ``None`` on miss / expiry."""
        ...

    async def delete(self, *, job_id: str) -> None:
        """Remove the cache entry. Idempotent."""
        ...


class RedisImageJobStatusStore(ImageJobStatusStore):
    """Redis HSET-backed hot status implementation."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> RedisImageJobStatusStore:
        from stabledge_mh.infra.job_queue.image_job_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    def _key(self, job_id: str) -> str:
        return f"{IMAGE_JOB_REDIS_STATUS_PREFIX}:{job_id}"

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
        mapping = {
            IMAGE_JOB_HOT_STATUS_FIELD_STATUS: status.value,
            IMAGE_JOB_HOT_STATUS_FIELD_UPDATED_AT_MS: str(updated_at_ms),
        }
        if error_code is not None:
            mapping[IMAGE_JOB_HOT_STATUS_FIELD_ERROR_CODE] = error_code
        if attempt_no is not None:
            mapping[IMAGE_JOB_HOT_STATUS_FIELD_ATTEMPT_NO] = str(attempt_no)
        key = self._key(job_id)
        # Pipeline so HSET + EXPIRE travel together. Without
        # pipelining a slow round trip could leave the hash without
        # a TTL and bloat Redis indefinitely.
        async with self._redis.pipeline(transaction=False) as pipe:
            pipe.hset(key, mapping=mapping)
            pipe.expire(key, ttl_seconds)
            await pipe.execute()

    async def get_status(self, *, job_id: str) -> ImageJobHotStatus | None:
        key = self._key(job_id)
        raw = await self._redis.hgetall(key)
        if not raw:
            return None
        return _parse_hot_status(job_id=job_id, fields=raw)

    async def delete(self, *, job_id: str) -> None:
        await self._redis.delete(self._key(job_id))


def _parse_hot_status(*, job_id: str, fields: Any) -> ImageJobHotStatus | None:
    """Project a Redis hash into :class:`ImageJobHotStatus`.

    Returns ``None`` when the hash is missing a known status value
    (a partial / corrupt entry); the application service falls back
    to PG on ``None``.
    """
    field_map = _coerce_field_map(fields)
    status_raw = field_map.get(IMAGE_JOB_HOT_STATUS_FIELD_STATUS)
    if not status_raw:
        return None
    try:
        status = ImageJobStatusEnum(status_raw)
    except ValueError:
        logger.warning(
            "image_job_status cache dropped malformed entry job_id=%s status=%s",
            job_id,
            status_raw,
        )
        return None
    updated_at_raw = field_map.get(IMAGE_JOB_HOT_STATUS_FIELD_UPDATED_AT_MS, "0")
    try:
        updated_at_ms = int(updated_at_raw)
    except (TypeError, ValueError):
        updated_at_ms = 0
    error_code = field_map.get(IMAGE_JOB_HOT_STATUS_FIELD_ERROR_CODE) or None
    attempt_no_raw = field_map.get(IMAGE_JOB_HOT_STATUS_FIELD_ATTEMPT_NO)
    try:
        attempt_no = int(attempt_no_raw) if attempt_no_raw is not None else None
    except (TypeError, ValueError):
        attempt_no = None
    return ImageJobHotStatus(
        job_id=job_id,
        status=status,
        updated_at_ms=updated_at_ms,
        error_code=error_code,
        attempt_no=attempt_no,
    )


def _coerce_field_map(fields: Any) -> dict[str, str]:
    if isinstance(fields, dict):
        return {_to_str(k): _to_str(v) for k, v in fields.items()}
    return {}


def _to_str(value: Any) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8")
    return str(value)


__all__ = [
    "ImageJobHotStatus",
    "ImageJobStatusStore",
    "RedisImageJobStatusStore",
]
