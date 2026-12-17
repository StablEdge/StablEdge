"""Idempotency cache contract for asynchronous video task submissions."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Protocol

from stabledge_mh.config.constants import VIDEO_TASK_REDIS_IDEMPOTENCY_PREFIX


class VideoTaskIdempotencyStore(Protocol):
    """Cache lookup / write contract for idempotent video submissions."""

    async def get_task_id(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
    ) -> str | None:
        """Return the cached ``task_id`` for the pair; ``None`` on miss."""
        ...

    async def remember(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
        task_id: str,
        ttl_seconds: int,
    ) -> None:
        """Cache the ``(caller_service, key) -> task_id`` mapping."""
        ...


class RedisVideoTaskIdempotencyStore(VideoTaskIdempotencyStore):
    """Redis-backed idempotency cache for video task submissions."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> "RedisVideoTaskIdempotencyStore":
        from stabledge_mh.infra.job_queue.video_task_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    @staticmethod
    def _fingerprint(caller_service: str, idempotency_key: str) -> str:
        payload = json.dumps(
            [caller_service, idempotency_key],
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        return hashlib.sha256(payload).hexdigest()

    def _key(self, caller_service: str, idempotency_key: str) -> str:
        return (
            f"{VIDEO_TASK_REDIS_IDEMPOTENCY_PREFIX}:"
            f"{self._fingerprint(caller_service, idempotency_key)}"
        )

    async def get_task_id(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
    ) -> str | None:
        if not idempotency_key:
            return None
        raw = await self._redis.get(self._key(caller_service, idempotency_key))
        if raw is None:
            return None
        if isinstance(raw, bytes):
            return raw.decode("utf-8")
        return str(raw)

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
            raise ValueError(
                f"video_task_idempotency ttl_seconds must be >= 1; got {ttl_seconds}"
            )
        await self._redis.set(
            name=self._key(caller_service, idempotency_key),
            value=task_id,
            ex=ttl_seconds,
        )


__all__ = ["RedisVideoTaskIdempotencyStore", "VideoTaskIdempotencyStore"]
