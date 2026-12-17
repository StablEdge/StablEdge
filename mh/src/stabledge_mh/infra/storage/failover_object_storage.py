r"""Multi-bucket failover decorator over the :class:`ObjectStorage` protocol.

Wraps a pre-built list of per-bucket :class:`ObjectStorage` instances
(one for each enabled bucket within one :class:`OssServiceEnum` slice)
and routes each :meth:`put_object` call to a single bucket, falling
through to the next on retryable errors. The decorator enforces three
contracts:

1. **Per-request pin**. The first bucket a request writes to becomes
   the "pinned" bucket for the rest of the call site's scope. Pinning
   keeps "one record's images + thumbnails land in one bucket" the
   common case; subsequent failures still propagate the pin to a
   fallback bucket. The pin is managed via :class:`ContextVar` inside
   an explicit :meth:`pin_scope` async context manager.

2. **Error classification drives failover**. The decorator only
   advances to the next candidate when
   :func:`classify_oss_upload_error` returns
   :class:`RetryableStorageError`. Non-retryable errors (auth, missing
   bucket, signatures, configuration) raise immediately so a config
   bug fails fast instead of multiplying across every bucket.

3. **Circuit breaker filtering**. Buckets in the breaker's Open state
   are skipped (without consuming a ``max_attempts`` slot when they
   are the pin and we have an alternative); the breaker decides when
   to half-open them.

Diagram (one :meth:`put_object` call inside :meth:`pin_scope`)::

    pin?            primaries (breaker filtered)
       \-- pinned bucket OK ---+              +-- attempt -- success?
       \-- pinned bucket fail -+--> next --   |
                                              |
    fallbacks (breaker filtered)              v
       \-- attempt -- success -- update pin --> return StoredObject
       \-- attempt -- retryable --> next
       \-- attempt -- non-retryable --> raise

Relation to the rest of the OSS stack:

* :class:`OssBucketsConfig.by_service` provides the inputs.
* :class:`CircuitBreaker` is the only side state outside the
  :class:`ContextVar`.
* :func:`classify_oss_upload_error` is the only place exception
  semantics are decided.
* :class:`ImageOssPersistService` is the caller that enters
  :meth:`pin_scope`.

Not the place for:

* YAML parsing or DTO construction.
* HTTP-level retries inside one bucket (single-bucket retries are
  intentionally NOT supported; the decorator is the only retry path).
"""

from __future__ import annotations

import logging
import random
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from typing import AsyncIterator, Final, Sequence

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.models.object_storage import StoredObject
from stabledge_mh.infra.storage.circuit_breaker import CircuitBreaker
from stabledge_mh.infra.storage.object_storage import ObjectStorage
from stabledge_mh.infra.storage.oss_bucket_config import OssBucketConfig, ServiceBucketSlice
from stabledge_mh.infra.storage.oss_bucket_constants import (
    OSS_PINNED_BUCKET_CONTEXTVAR_NAME,
)
from stabledge_mh.infra.storage.storage_errors import (
    NonRetryableStorageError,
    RetryableStorageError,
    StorageError,
    classify_oss_upload_error,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

# Module-level ContextVar. The name comes from the constants module so
# diagnostics tooling (and the magic-value audit) sees one canonical
# literal. ``default=None`` means "no bucket pinned yet"; ``pin_scope``
# resets the var on exit so two sibling tasks in the same event loop
# never inherit each other's pin.
_pinned_bucket: ContextVar[str | None] = ContextVar(OSS_PINNED_BUCKET_CONTEXTVAR_NAME, default=None)


@dataclass(frozen=True, slots=True)
class _Candidate:
    """One (bucket-name, storage) pair the decorator may try."""

    bucket_name: str
    storage: ObjectStorage
    config: OssBucketConfig


class FailoverObjectStorage(ObjectStorage):
    """``ObjectStorage`` decorator that fans out to multiple buckets.

    Construction owns ``primaries``, ``fallbacks``, and ``breaker``
    plus an optional RNG seed (used by tests to make weighted
    selection deterministic). The decorator does NOT mutate any of
    its constructor arguments; per-request state lives entirely in
    :class:`ContextVar`.
    """

    _MIN_MAX_ATTEMPTS: Final[int] = 1

    def __init__(
        self,
        *,
        primaries: Sequence[_Candidate],
        fallbacks: Sequence[_Candidate],
        breaker: CircuitBreaker,
        max_attempts: int,
        rng: random.Random | None = None,
    ) -> None:
        if not primaries and not fallbacks:
            raise ValueError("FailoverObjectStorage requires at least one candidate")
        self._primaries: tuple[_Candidate, ...] = tuple(primaries)
        self._fallbacks: tuple[_Candidate, ...] = tuple(fallbacks)
        self._breaker = breaker
        self._max_attempts = max(self._MIN_MAX_ATTEMPTS, int(max_attempts))
        self._rng = rng or random.Random()
        self._by_name: dict[str, _Candidate] = {
            candidate.bucket_name: candidate for candidate in (*self._primaries, *self._fallbacks)
        }

    @asynccontextmanager
    async def pin_scope(self) -> AsyncIterator[None]:
        """Acquire a fresh pin context; reset on exit (even on exception).

        ``ContextVar`` already isolates state per ``asyncio.Task``, but
        the same task may run several :meth:`persist` calls in a
        loop (batch jobs, unit tests). Without an explicit reset the
        second call would inherit the first call's pin. The scope
        sets the variable to ``None`` on entry, then resets via the
        token on exit so nested scopes restore the outer pin.
        """
        token = _pinned_bucket.set(None)
        try:
            yield
        finally:
            _pinned_bucket.reset(token)

    async def put_object(
        self,
        *,
        object_key: str,
        content: bytes,
        content_type: str | None,
    ) -> StoredObject:
        """Try each candidate bucket in order; surface the first success."""
        order = self._candidate_order()
        if not order:
            raise NonRetryableStorageError(
                "no candidate OSS bucket available (every breaker open or no buckets configured)",
                kind=None,
            )
        last_exc: StorageError | None = None
        attempts = 0
        for candidate in order:
            if attempts >= self._max_attempts:
                break
            if not self._breaker.can_attempt(candidate.bucket_name):
                logger.info(
                    "oss_failover skipping bucket=%s reason=breaker_open",
                    candidate.bucket_name,
                )
                continue
            attempts += 1
            try:
                stored = await candidate.storage.put_object(
                    object_key=object_key,
                    content=content,
                    content_type=content_type,
                )
            except Exception as exc:
                classified = classify_oss_upload_error(exc)
                classified.bucket_name = candidate.bucket_name
                if isinstance(classified, NonRetryableStorageError):
                    logger.error(
                        "oss_failover non_retryable bucket=%s error=%s",
                        candidate.bucket_name,
                        classified,
                    )
                    self._breaker.record_failure(candidate.bucket_name)
                    raise classified from exc
                logger.warning(
                    "oss_failover retryable bucket=%s kind=%s error=%s",
                    candidate.bucket_name,
                    classified.kind.value if classified.kind else "unknown",
                    classified,
                )
                self._breaker.record_failure(candidate.bucket_name)
                last_exc = classified
                continue
            self._breaker.record_success(candidate.bucket_name)
            if _pinned_bucket.get() is None:
                _pinned_bucket.set(candidate.bucket_name)
            return stored
        if last_exc is not None:
            raise last_exc
        raise NonRetryableStorageError(
            "every OSS bucket skipped by circuit breaker; no upload attempt was made",
            kind=None,
        )

    def presign_get_object(
        self,
        *,
        object_key: str,
        expires_seconds: int,
    ) -> str:
        """Sign a GET URL using the bucket pinned by the current persist scope."""

        pinned = _pinned_bucket.get()
        candidate = self._by_name.get(pinned) if pinned is not None else None
        if candidate is None:
            order = self._candidate_order()
            candidate = order[0] if order else None
        if candidate is None:
            raise NonRetryableStorageError(
                "no candidate OSS bucket available for signed URL",
                kind=None,
            )
        signer = getattr(candidate.storage, "presign_get_object", None)
        if signer is None:
            raise NonRetryableStorageError(
                f"OSS bucket {candidate.bucket_name} does not support signed GET URLs",
                kind=None,
            )
        return str(
            signer(
                object_key=object_key,
                expires_seconds=expires_seconds,
            )
        )

    def _candidate_order(self) -> list[_Candidate]:
        """Compute the candidate try-order respecting pin + weight + role."""
        order: list[_Candidate] = []
        pinned = _pinned_bucket.get()
        if pinned is not None:
            candidate = self._by_name.get(pinned)
            if candidate is not None:
                order.append(candidate)
        order.extend(self._weighted_pick(self._primaries, exclude=pinned))
        order.extend(self._weighted_pick(self._fallbacks, exclude=pinned))
        return order

    def _weighted_pick(
        self,
        candidates: Sequence[_Candidate],
        *,
        exclude: str | None,
    ) -> list[_Candidate]:
        """Order ``candidates`` by weighted sampling, deterministic for tests.

        ``random.Random.shuffle`` would lose weight bias; instead we
        draw a weighted-without-replacement permutation. With low
        candidate counts the cost is negligible.
        """
        pool = [c for c in candidates if c.bucket_name != exclude]
        if not pool:
            return []
        if len(pool) == 1:
            return list(pool)
        remaining = list(pool)
        ordered: list[_Candidate] = []
        while remaining:
            total = sum(max(1, c.config.weight) for c in remaining)
            draw = self._rng.uniform(0, total)
            cumulative = 0.0
            for index, candidate in enumerate(remaining):
                cumulative += max(1, candidate.config.weight)
                if draw <= cumulative:
                    ordered.append(candidate)
                    remaining.pop(index)
                    break
        return ordered

    @classmethod
    def from_service_slice(
        cls,
        *,
        slice_: ServiceBucketSlice,
        breaker: CircuitBreaker,
        max_attempts: int,
        bucket_factory,
        rng: random.Random | None = None,
    ) -> "FailoverObjectStorage":
        """Build the decorator from one validated service slice.

        :param bucket_factory: callable ``(OssBucketConfig) -> ObjectStorage``.
            The composition root passes in
            :class:`AliyunOSSObjectStorage` per bucket so tests can
            inject fakes here without monkeypatching the SDK.
        """
        primaries = tuple(
            _Candidate(
                bucket_name=bucket.name,
                storage=bucket_factory(bucket),
                config=bucket,
            )
            for bucket in slice_.primaries
        )
        fallbacks = tuple(
            _Candidate(
                bucket_name=bucket.name,
                storage=bucket_factory(bucket),
                config=bucket,
            )
            for bucket in slice_.fallbacks
        )
        return cls(
            primaries=primaries,
            fallbacks=fallbacks,
            breaker=breaker,
            max_attempts=max_attempts,
            rng=rng,
        )


@asynccontextmanager
async def maybe_pin_scope(storage: object) -> AsyncIterator[None]:
    """Enter ``storage.pin_scope`` when available; no-op otherwise.

    Used by application services that want to opt into per-request
    bucket pinning without coupling to :class:`FailoverObjectStorage`
    in their type hints. Probing for the attribute via
    :func:`getattr` keeps the :class:`ObjectStorage` protocol
    surface unchanged.
    """
    pin_scope_fn = getattr(storage, "pin_scope", None)
    if pin_scope_fn is None:
        yield
        return
    async with pin_scope_fn():
        yield


__all__ = [
    "FailoverObjectStorage",
    "maybe_pin_scope",
    "RetryableStorageError",
    "NonRetryableStorageError",
]
