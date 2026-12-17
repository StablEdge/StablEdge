"""Process-local token-bucket rate limiter.

Used as the dev / test fallback when ``Settings.redis_url`` is empty;
``app/main.py`` startup health check refuses this fallback in
production (``APP_ENV=prod``) so a quota miss never silently degrades
to a single-worker bucket.

Algorithm: classical token-bucket parameterised by ``capacity`` and
``refill_rate`` (tokens / second). Each ``acquire`` call lazily
refills the bucket since the last operation, then atomically debits
``weight`` tokens or raises :class:`RateLimitExceededError`. The
``asyncio.Lock`` makes the read-modify-write sequence safe under
async concurrency on a single event loop; with multiple workers the
in-memory bucket is no longer correct (this is the precise reason
production must use Redis).
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.infra.rate_limit.rate_limiter import (
    RateLimiter,
    RateLimitExceededError,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)


@dataclass(slots=True)
class _BucketState:
    tokens: float
    last_refill_unix: float


class InMemoryTokenBucketRateLimiter(RateLimiter):
    """Process-local token-bucket implementation.

    :param per_minute_capacity: per-provider capacity / refill window.
        ``per_provider`` overrides this for specific providers; missing
        entries fall back to ``per_minute_default``. ``capacity`` is
        equal to ``per_minute_default`` so a freshly initialised bucket
        starts full and absorbs a one-minute burst.
    """

    def __init__(
        self,
        *,
        per_minute_default: int,
        per_provider: dict[ProviderEnum, int] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if per_minute_default < 1:
            raise ValueError(f"per_minute_default must be >= 1; got {per_minute_default}")
        self._per_minute_default = per_minute_default
        self._per_provider: dict[ProviderEnum, int] = dict(per_provider or {})
        for provider, limit in self._per_provider.items():
            if limit < 1:
                raise ValueError(
                    f"per-provider limit for {provider.value} must be >= 1; got {limit}"
                )
        self._clock = clock
        self._buckets: dict[ProviderEnum, _BucketState] = {}
        self._lock = asyncio.Lock()

    def _capacity_for(self, provider: ProviderEnum) -> int:
        return self._per_provider.get(provider, self._per_minute_default)

    async def acquire(
        self,
        provider: ProviderEnum,
        *,
        weight: int = 1,
    ) -> None:
        if weight < 1:
            raise ValueError(f"weight must be >= 1; got {weight}")
        capacity = self._capacity_for(provider)
        refill_rate_per_second = capacity / 60.0

        async with self._lock:
            now = self._clock()
            bucket = self._buckets.get(provider)
            if bucket is None:
                bucket = _BucketState(tokens=float(capacity), last_refill_unix=now)
                self._buckets[provider] = bucket
            else:
                elapsed = max(0.0, now - bucket.last_refill_unix)
                bucket.tokens = min(
                    float(capacity),
                    bucket.tokens + elapsed * refill_rate_per_second,
                )
                bucket.last_refill_unix = now

            if bucket.tokens + 1e-9 < weight:
                deficit = weight - bucket.tokens
                retry_after = (
                    deficit / refill_rate_per_second if refill_rate_per_second > 0 else None
                )
                logger.warning(
                    "rate_limiter exhausted backend=in_memory provider=%s "
                    "weight=%d available=%.3f capacity=%d retry_after=%.3f",
                    provider.value,
                    weight,
                    bucket.tokens,
                    capacity,
                    retry_after if retry_after is not None else 0.0,
                )
                raise RateLimitExceededError(
                    provider=provider,
                    weight=weight,
                    retry_after_seconds=retry_after,
                )
            bucket.tokens -= float(weight)
