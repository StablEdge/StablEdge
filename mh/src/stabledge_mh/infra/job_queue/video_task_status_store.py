"""Hot-status cache contract for asynchronous video tasks."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Protocol

from stabledge_mh.config.constants import (
    VIDEO_TASK_HOT_STATUS_FIELD_ATTEMPT_COUNT,
    VIDEO_TASK_HOT_STATUS_FIELD_ERROR_CODE,
    VIDEO_TASK_HOT_STATUS_FIELD_STATUS,
    VIDEO_TASK_HOT_STATUS_FIELD_UPDATED_AT_MS,
    VIDEO_TASK_QUEUE_LOGGER,
    VIDEO_TASK_REDIS_STATUS_PREFIX,
)
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum

logger = logging.getLogger(VIDEO_TASK_QUEUE_LOGGER)


@dataclass(slots=True, frozen=True)
class VideoTaskHotStatus:
    """Cached lifecycle slice surfaced to the video status endpoint."""

    task_id: str
    status: VideoTaskStatusEnum
    updated_at_ms: int
    error_code: str | None = None
    attempt_count: int | None = None


class VideoTaskStatusStore(Protocol):
    """Read / write contract for the video hot status cache."""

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
        """Write the latest status snapshot to the cache."""
        ...

    async def get_status(self, *, task_id: str) -> VideoTaskHotStatus | None:
        """Read the cached snapshot. Returns ``None`` on miss / expiry."""
        ...

    async def delete(self, *, task_id: str) -> None:
        """Remove the cache entry. Idempotent."""
        ...


class RedisVideoTaskStatusStore(VideoTaskStatusStore):
    """Redis HSET-backed hot status implementation for video tasks."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> "RedisVideoTaskStatusStore":
        from stabledge_mh.infra.job_queue.video_task_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    def _key(self, task_id: str) -> str:
        return f"{VIDEO_TASK_REDIS_STATUS_PREFIX}:{task_id}"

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
        mapping = {
            VIDEO_TASK_HOT_STATUS_FIELD_STATUS: status.value,
            VIDEO_TASK_HOT_STATUS_FIELD_UPDATED_AT_MS: str(updated_at_ms),
        }
        if error_code is not None:
            mapping[VIDEO_TASK_HOT_STATUS_FIELD_ERROR_CODE] = error_code
        if attempt_count is not None:
            mapping[VIDEO_TASK_HOT_STATUS_FIELD_ATTEMPT_COUNT] = str(attempt_count)
        key = self._key(task_id)
        async with self._redis.pipeline(transaction=False) as pipe:
            pipe.hset(key, mapping=mapping)
            pipe.expire(key, ttl_seconds)
            await pipe.execute()

    async def get_status(self, *, task_id: str) -> VideoTaskHotStatus | None:
        raw = await self._redis.hgetall(self._key(task_id))
        if not raw:
            return None
        return _parse_hot_status(task_id=task_id, fields=raw)

    async def delete(self, *, task_id: str) -> None:
        await self._redis.delete(self._key(task_id))


def _parse_hot_status(*, task_id: str, fields: Any) -> VideoTaskHotStatus | None:
    field_map = _coerce_field_map(fields)
    status_raw = field_map.get(VIDEO_TASK_HOT_STATUS_FIELD_STATUS)
    if not status_raw:
        return None
    try:
        status = VideoTaskStatusEnum(status_raw)
    except ValueError:
        logger.warning(
            "video_task_status cache dropped malformed entry task_id=%s status=%s",
            task_id,
            status_raw,
        )
        return None
    try:
        updated_at_ms = int(field_map.get(VIDEO_TASK_HOT_STATUS_FIELD_UPDATED_AT_MS, "0"))
    except (TypeError, ValueError):
        updated_at_ms = 0
    attempt_count_raw = field_map.get(VIDEO_TASK_HOT_STATUS_FIELD_ATTEMPT_COUNT)
    try:
        attempt_count = int(attempt_count_raw) if attempt_count_raw is not None else None
    except (TypeError, ValueError):
        attempt_count = None
    return VideoTaskHotStatus(
        task_id=task_id,
        status=status,
        updated_at_ms=updated_at_ms,
        error_code=field_map.get(VIDEO_TASK_HOT_STATUS_FIELD_ERROR_CODE) or None,
        attempt_count=attempt_count,
    )


def _coerce_field_map(fields: Any) -> dict[str, str]:
    if isinstance(fields, dict):
        return {_to_str(k): _to_str(v) for k, v in fields.items()}
    return {}


def _to_str(value: Any) -> str:
    if isinstance(value, bytes):
        return value.decode("utf-8")
    return str(value)


__all__ = ["RedisVideoTaskStatusStore", "VideoTaskHotStatus", "VideoTaskStatusStore"]
