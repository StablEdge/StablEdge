"""Idempotency-key store for asynchronous image job submissions.

Callers that retry a submission with the same ``Idempotency-Key``
expect to see the *same* ``job_id`` rather than a fresh one. The
canonical answer lives in PG (unique index on
``(caller_service, idempotency_key)``) so even after a Redis flush
duplicate retries are still deduplicated; the Redis store exists
to short-circuit the PG read on the hot retry path.

The keys are scoped by ``caller_service`` so two upstream services
that happen to share an idempotency key string cannot collide. To
avoid Redis key collisions on naive ``a:b`` style concatenation -
e.g. ``caller_service="a:b", idempotency_key="c"`` would otherwise
hit the same Redis key as ``caller_service="a", idempotency_key="b:c"``
- the (caller_service, idempotency_key) tuple is canonicalised to
a JSON array and hashed with SHA-256 before being used as the
Redis key. PG still indexes the original strings so the
authoritative dedupe contract is untouched; the hash is only a
collision-safe Redis identifier.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any, Protocol

from stabledge_mh.config.constants import IMAGE_JOB_REDIS_IDEMPOTENCY_PREFIX


class ImageJobIdempotencyStore(Protocol):
    """Cache lookup / write contract for idempotent submissions."""

    async def get_job_id(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
    ) -> str | None:
        """Return the cached ``job_id`` for the pair; ``None`` on miss."""
        ...

    async def remember(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
        job_id: str,
        ttl_seconds: int,
    ) -> None:
        """Cache the ``(caller_service, key) -> job_id`` mapping."""
        ...


class RedisImageJobIdempotencyStore(ImageJobIdempotencyStore):
    """Redis GET/SET implementation."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> RedisImageJobIdempotencyStore:
        from stabledge_mh.infra.job_queue.image_job_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    @staticmethod
    def _fingerprint(caller_service: str, idempotency_key: str) -> str:
        """Return a collision-safe fingerprint of the (caller, key) pair.

        Uses ``json.dumps`` with deterministic settings so the byte
        sequence is unambiguous even when either field contains
        ``":"``, unicode, or whitespace; then SHA-256 to fit within
        Redis key-length expectations. Both inputs are passed as a
        two-element list rather than concatenated so adversarial
        delimiter injection cannot produce a hash collision against
        a different ``(caller_service, idempotency_key)`` pair.
        """
        payload = json.dumps(
            [caller_service, idempotency_key],
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        return hashlib.sha256(payload).hexdigest()

    def _key(self, caller_service: str, idempotency_key: str) -> str:
        return (
            f"{IMAGE_JOB_REDIS_IDEMPOTENCY_PREFIX}:"
            f"{self._fingerprint(caller_service, idempotency_key)}"
        )

    async def get_job_id(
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
        job_id: str,
        ttl_seconds: int,
    ) -> None:
        if not idempotency_key:
            return
        if ttl_seconds < 1:
            raise ValueError(f"image_job_idempotency ttl_seconds must be >= 1; got {ttl_seconds}")
        await self._redis.set(
            name=self._key(caller_service, idempotency_key),
            value=job_id,
            ex=ttl_seconds,
        )


__all__ = [
    "ImageJobIdempotencyStore",
    "RedisImageJobIdempotencyStore",
]
