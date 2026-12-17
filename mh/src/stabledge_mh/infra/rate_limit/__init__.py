"""Rate-limit infrastructure for the image domain.

A per-provider token bucket so the hub does not exceed
upstream vendor quotas (Azure GPT-image production limit is ``2 / min``,
Vertex Gemini image preview is also bounded). The infrastructure ships
two interchangeable implementations:

* :class:`RedisTokenBucketRateLimiter` for production: a Lua-script
  driven, per-key atomic reserve that survives multi-worker replicas.
* :class:`InMemoryTokenBucketRateLimiter` for ``dev`` / ``test`` only:
  a process-local fallback used when ``REDIS_URL`` is empty. Production
  startup MUST refuse to fall back; the composition root raises
  ``ConfigurationException`` instead of silently picking the in-memory
  bucket.
"""

from stabledge_mh.infra.rate_limit.in_memory_token_bucket import (
    InMemoryTokenBucketRateLimiter,
)
from stabledge_mh.infra.rate_limit.rate_limiter import RateLimiter
from stabledge_mh.infra.rate_limit.redis_token_bucket import RedisTokenBucketRateLimiter

__all__ = [
    "RateLimiter",
    "InMemoryTokenBucketRateLimiter",
    "RedisTokenBucketRateLimiter",
]
