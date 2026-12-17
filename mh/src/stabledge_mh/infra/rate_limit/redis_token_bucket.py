"""Redis-backed token-bucket rate limiter (production path).

Why Lua: per-provider buckets need atomic read-update-write across
multiple workers. ``MULTI``/``WATCH`` round-trips would race; a Lua
script is single-shot from Redis's perspective and is the canonical
approach (cf. ``redis-rs`` / ``ratelimit`` libraries).

Bucket key: ``model_hub:image_rate_limit:<provider>``.
Hash fields: ``tokens`` (float as string), ``ts`` (last refill in
unix-ms as integer string).
TTL: ``2 * (capacity / refill_rate)`` ms, floor 60 seconds, so quiet
buckets don't stick around forever after a failover.

Lazy import: ``redis.asyncio`` is imported inside :class:`__init__`
so dev/test environments without the redis package can import this
module (and the composition root reads the toggle) without crashing.
``app.config.settings`` enforces that prod environments configure a
real ``redis_url``; the lazy import lets us defer the dependency error
to construction time so unit tests can monkeypatch the import.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from typing import Any

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.infra.rate_limit.rate_limiter import (
    RateLimiter,
    RateLimitExceededError,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

# Lua script: atomic ``acquire``.
#   KEYS[1] = bucket key
#   ARGV[1] = capacity
#   ARGV[2] = refill_rate_per_second
#   ARGV[3] = now_unix_ms
#   ARGV[4] = weight
#   ARGV[5] = ttl_ms
# Return: { allowed (0/1), remaining_tokens (float as string),
#           deficit (float as string when not allowed; 0 when allowed) }
_RESERVE_LUA = """
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local weight = tonumber(ARGV[4])
local ttl = tonumber(ARGV[5])

local data = redis.call("HMGET", key, "tokens", "ts")
local tokens = tonumber(data[1])
local last_ts = tonumber(data[2])
if tokens == nil then
  tokens = capacity
end
if last_ts == nil then
  last_ts = now
end

local elapsed = math.max(0, now - last_ts) / 1000.0
tokens = math.min(capacity, tokens + elapsed * rate)

local allowed = 0
local deficit = 0
if tokens + 0.000001 >= weight then
  tokens = tokens - weight
  allowed = 1
else
  deficit = weight - tokens
end

redis.call("HSET", key, "tokens", tokens, "ts", now)
redis.call("PEXPIRE", key, ttl)
return { allowed, tostring(tokens), tostring(deficit) }
"""


class RedisTokenBucketRateLimiter(RateLimiter):
    """Per-provider token bucket backed by a single Redis hash key.

    Construct via :meth:`from_redis_url` to materialise both the redis
    client and the rate limiter in one call. Tests inject a fake
    client (e.g. ``fakeredis.FakeAsyncRedis``) directly.
    """

    _key_prefix = "model_hub:image_rate_limit"

    def __init__(
        self,
        *,
        redis_client: Any,
        per_minute_default: int,
        per_provider: dict[ProviderEnum, int] | None = None,
        clock_ms: Callable[[], int] = lambda: int(time.time() * 1000),
    ) -> None:
        if per_minute_default < 1:
            raise ValueError(f"per_minute_default must be >= 1; got {per_minute_default}")
        self._redis = redis_client
        self._per_minute_default = per_minute_default
        self._per_provider: dict[ProviderEnum, int] = dict(per_provider or {})
        for provider, limit in self._per_provider.items():
            if limit < 1:
                raise ValueError(
                    f"per-provider limit for {provider.value} must be >= 1; got {limit}"
                )
        self._clock_ms = clock_ms
        self._script_sha: str | None = None
        self._reserve_script_text = _RESERVE_LUA

    @classmethod
    def from_redis_url(
        cls,
        *,
        redis_url: str,
        per_minute_default: int,
        per_provider: dict[ProviderEnum, int] | None = None,
    ) -> RedisTokenBucketRateLimiter:
        """Build a limiter from a redis URL.

        :raises ConfigurationException: when the ``redis`` package is
            not installed; production deployments must add it to the
            project dependencies (``redis>=5.0``).
        """
        try:
            import redis.asyncio as redis_asyncio  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ConfigurationException(
                "Redis-backed rate limiter requires the 'redis' package "
                "(>=5.0). Install with `uv add redis>=5.0` and re-lock."
            ) from exc
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(
            redis_client=client,
            per_minute_default=per_minute_default,
            per_provider=per_provider,
        )

    def _capacity_for(self, provider: ProviderEnum) -> int:
        return self._per_provider.get(provider, self._per_minute_default)

    def _bucket_key(self, provider: ProviderEnum) -> str:
        return f"{self._key_prefix}:{provider.value}"

    async def _eval_reserve(
        self,
        *,
        key: str,
        capacity: int,
        refill_rate: float,
        now_ms: int,
        weight: int,
        ttl_ms: int,
    ) -> tuple[int, float, float]:
        """Run the reserve script, caching the SHA after first call."""
        args = [capacity, refill_rate, now_ms, weight, ttl_ms]
        if self._script_sha is None:
            try:
                self._script_sha = await self._redis.script_load(self._reserve_script_text)
            except Exception:
                # Cluster nodes may not have the script cached; fall
                # back to direct ``EVAL`` and let Redis resolve.
                self._script_sha = None
        if self._script_sha is not None:
            try:
                raw = await self._redis.evalsha(self._script_sha, 1, key, *args)
            except Exception as exc:
                # ``acquire`` is non-idempotent: if Redis executed the
                # Lua script but the client saw a timeout / connection
                # reset, retrying would debit the bucket twice. Only
                # retry the well-known NOSCRIPT cache-miss case; all
                # other errors bubble up to the caller unchanged.
                if not _is_no_script_error(exc):
                    raise
                self._script_sha = None
                raw = await self._redis.eval(self._reserve_script_text, 1, key, *args)
        else:
            raw = await self._redis.eval(self._reserve_script_text, 1, key, *args)
        allowed_raw, tokens_raw, deficit_raw = raw
        allowed = int(allowed_raw)
        tokens = float(tokens_raw)
        deficit = float(deficit_raw)
        return allowed, tokens, deficit

    async def acquire(
        self,
        provider: ProviderEnum,
        *,
        weight: int = 1,
    ) -> None:
        if weight < 1:
            raise ValueError(f"weight must be >= 1; got {weight}")
        capacity = self._capacity_for(provider)
        refill_rate = capacity / 60.0
        ttl_ms = max(60_000, int((capacity / refill_rate) * 2_000)) if refill_rate > 0 else 60_000
        key = self._bucket_key(provider)
        now_ms = self._clock_ms()

        allowed, remaining, deficit = await self._eval_reserve(
            key=key,
            capacity=capacity,
            refill_rate=refill_rate,
            now_ms=now_ms,
            weight=weight,
            ttl_ms=ttl_ms,
        )
        if not allowed:
            retry_after = deficit / refill_rate if refill_rate > 0 else None
            logger.warning(
                "rate_limiter exhausted backend=redis provider=%s weight=%d "
                "remaining=%.3f capacity=%d retry_after=%.3f",
                provider.value,
                weight,
                remaining,
                capacity,
                retry_after if retry_after is not None else 0.0,
            )
            raise RateLimitExceededError(
                provider=provider,
                weight=weight,
                retry_after_seconds=retry_after,
            )


def _is_no_script_error(exc: Exception) -> bool:
    """Return True iff a Redis error indicates missing cached script."""
    text = f"{exc.__class__.__name__}: {exc}".upper()
    return "NOSCRIPT" in text or "NO MATCHING SCRIPT" in text
