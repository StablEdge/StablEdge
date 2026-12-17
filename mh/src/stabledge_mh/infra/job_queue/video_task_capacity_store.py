"""Provider/model capacity gates for asynchronous video task submission."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Any, Protocol

from stabledge_mh.config.constants import VIDEO_TASK_REDIS_CAPACITY_PREFIX
from stabledge_mh.domain.enums.provider_enum import ProviderEnum


@dataclass(frozen=True, slots=True)
class VideoSubmitTokenDecision:
    """Result of attempting to consume one provider submit token."""

    acquired: bool
    retry_after_seconds: float | None = None


class VideoTaskCapacityStore(Protocol):
    """Provider/model capacity control used by the video submit worker."""

    async def try_acquire_active_slot(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        task_id: str,
        limit: int,
        ttl_seconds: int,
    ) -> bool:
        """Reserve one active generation slot for ``task_id`` if available."""
        ...

    async def release_active_slot(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        task_id: str,
    ) -> None:
        """Release a previously reserved active generation slot."""
        ...

    async def try_acquire_submit_token(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        rpm_limit: int,
    ) -> VideoSubmitTokenDecision:
        """Consume one submit-RPM token if available."""
        ...


_ACTIVE_ACQUIRE_LUA = """
local key = KEYS[1]
local task_id = ARGV[1]
local limit = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttl_ms = tonumber(ARGV[4])

redis.call("ZREMRANGEBYSCORE", key, "-inf", now - ttl_ms)
if redis.call("ZSCORE", key, task_id) ~= false then
  redis.call("ZADD", key, now, task_id)
  redis.call("PEXPIRE", key, ttl_ms)
  return 1
end
if redis.call("ZCARD", key) < limit then
  redis.call("ZADD", key, now, task_id)
  redis.call("PEXPIRE", key, ttl_ms)
  return 1
end
redis.call("PEXPIRE", key, ttl_ms)
return 0
"""

_RPM_ACQUIRE_LUA = """
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])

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
if tokens + 0.000001 >= 1 then
  tokens = tokens - 1
  allowed = 1
else
  deficit = 1 - tokens
end

redis.call("HSET", key, "tokens", tokens, "ts", now)
redis.call("PEXPIRE", key, ttl)
return { allowed, tostring(deficit) }
"""


class RedisVideoTaskCapacityStore(VideoTaskCapacityStore):
    """Redis-backed provider/model capacity control."""

    def __init__(self, *, redis_client: Any) -> None:
        self._redis = redis_client
        self._active_script_sha: str | None = None
        self._rpm_script_sha: str | None = None

    @classmethod
    def from_redis_url(cls, *, redis_url: str) -> "RedisVideoTaskCapacityStore":
        from stabledge_mh.infra.job_queue.video_task_queue import _load_redis_module

        redis_asyncio = _load_redis_module()
        client = redis_asyncio.from_url(
            redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        return cls(redis_client=client)

    async def try_acquire_active_slot(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        task_id: str,
        limit: int,
        ttl_seconds: int,
    ) -> bool:
        if limit < 1:
            raise ValueError(f"active slot limit must be >= 1; got {limit}")
        if ttl_seconds < 1:
            raise ValueError(f"active slot ttl_seconds must be >= 1; got {ttl_seconds}")
        key = _active_key(provider=provider, provider_model=provider_model)
        ttl_ms = ttl_seconds * 1000
        now_ms = int(time.time() * 1000)
        raw = await self._eval_script(
            script_attr="_active_script_sha",
            script_text=_ACTIVE_ACQUIRE_LUA,
            keys=[key],
            args=[task_id, limit, now_ms, ttl_ms],
        )
        return bool(int(raw))

    async def release_active_slot(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        task_id: str,
    ) -> None:
        await self._redis.zrem(
            _active_key(provider=provider, provider_model=provider_model),
            task_id,
        )

    async def try_acquire_submit_token(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        rpm_limit: int,
    ) -> VideoSubmitTokenDecision:
        if rpm_limit < 1:
            raise ValueError(f"rpm_limit must be >= 1; got {rpm_limit}")
        key = _rpm_key(provider=provider, provider_model=provider_model)
        refill_rate = rpm_limit / 60.0
        ttl_ms = 120_000
        now_ms = int(time.time() * 1000)
        raw = await self._eval_script(
            script_attr="_rpm_script_sha",
            script_text=_RPM_ACQUIRE_LUA,
            keys=[key],
            args=[rpm_limit, refill_rate, now_ms, ttl_ms],
        )
        allowed = bool(int(raw[0]))
        deficit = float(raw[1])
        retry_after = deficit / refill_rate if not allowed and refill_rate > 0 else None
        return VideoSubmitTokenDecision(
            acquired=allowed,
            retry_after_seconds=retry_after,
        )

    async def _eval_script(
        self,
        *,
        script_attr: str,
        script_text: str,
        keys: list[str],
        args: list[Any],
    ) -> Any:
        script_sha = getattr(self, script_attr)
        if script_sha is None:
            try:
                script_sha = await self._redis.script_load(script_text)
                setattr(self, script_attr, script_sha)
            except Exception:
                script_sha = None
        if script_sha is not None:
            try:
                return await self._redis.evalsha(script_sha, len(keys), *keys, *args)
            except Exception as exc:
                if "NOSCRIPT" not in f"{exc.__class__.__name__}: {exc}".upper():
                    raise
                setattr(self, script_attr, None)
        return await self._redis.eval(script_text, len(keys), *keys, *args)


class InMemoryVideoTaskCapacityStore(VideoTaskCapacityStore):
    """Process-local video capacity store for tests and local memory mode."""

    def __init__(self, *, clock: Any = time.monotonic) -> None:
        self._clock = clock
        self._active: dict[tuple[str, str], dict[str, float]] = {}
        self._rpm: dict[tuple[str, str], tuple[float, float]] = {}
        self._lock = asyncio.Lock()

    async def try_acquire_active_slot(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        task_id: str,
        limit: int,
        ttl_seconds: int,
    ) -> bool:
        if limit < 1:
            raise ValueError(f"active slot limit must be >= 1; got {limit}")
        if ttl_seconds < 1:
            raise ValueError(f"active slot ttl_seconds must be >= 1; got {ttl_seconds}")
        key = (provider.value, provider_model)
        now = self._clock()
        async with self._lock:
            active = self._active.setdefault(key, {})
            expired = [item for item, expires_at in active.items() if expires_at <= now]
            for item in expired:
                active.pop(item, None)
            if task_id in active or len(active) < limit:
                active[task_id] = now + ttl_seconds
                return True
            return False

    async def release_active_slot(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        task_id: str,
    ) -> None:
        async with self._lock:
            self._active.get((provider.value, provider_model), {}).pop(task_id, None)

    async def try_acquire_submit_token(
        self,
        *,
        provider: ProviderEnum,
        provider_model: str,
        rpm_limit: int,
    ) -> VideoSubmitTokenDecision:
        if rpm_limit < 1:
            raise ValueError(f"rpm_limit must be >= 1; got {rpm_limit}")
        key = (provider.value, provider_model)
        refill_rate = rpm_limit / 60.0
        now = self._clock()
        async with self._lock:
            tokens, last_refill = self._rpm.get(key, (float(rpm_limit), now))
            elapsed = max(0.0, now - last_refill)
            tokens = min(float(rpm_limit), tokens + elapsed * refill_rate)
            if tokens + 1e-9 >= 1:
                self._rpm[key] = (tokens - 1, now)
                return VideoSubmitTokenDecision(acquired=True)
            deficit = 1 - tokens
            self._rpm[key] = (tokens, now)
        return VideoSubmitTokenDecision(
            acquired=False,
            retry_after_seconds=deficit / refill_rate if refill_rate > 0 else None,
        )


def _active_key(*, provider: ProviderEnum, provider_model: str) -> str:
    return f"{VIDEO_TASK_REDIS_CAPACITY_PREFIX}:active:{provider.value}:{provider_model}"


def _rpm_key(*, provider: ProviderEnum, provider_model: str) -> str:
    return f"{VIDEO_TASK_REDIS_CAPACITY_PREFIX}:rpm:{provider.value}:{provider_model}"


__all__ = [
    "InMemoryVideoTaskCapacityStore",
    "RedisVideoTaskCapacityStore",
    "VideoSubmitTokenDecision",
    "VideoTaskCapacityStore",
]
