"""Per-bucket circuit breaker for the OSS multi-bucket failover stack.

Implements the classic three-state Closed / Open / HalfOpen machine,
keyed by OSS bucket name. The breaker is process-local: it lives in
the lifetime of the :class:`FailoverObjectStorage` instance and is
discarded together with it when the YAML signature cache invalidates
the composition graph. Multi-pod consistency is intentionally NOT a
goal; the Git-Ops deployment model treats each pod's breaker as an
independent observer of the same upstream availability signal.

State diagram::

    +--------+ failure_threshold reached      +------+
    | Closed |--------------------------------| Open |
    +--------+                                +------+
        ^                                        |
        |                  open_seconds elapsed  |
        | probe success                          v
        |                                  +----------+
        |                  probe failure   | HalfOpen |
        +----------------------------------+----------+

Relation to the rest of the OSS stack:

* :mod:`app.infra.storage.failover_object_storage` is the only
  consumer. It calls :meth:`CircuitBreaker.can_attempt` before each
  candidate bucket attempt, then :meth:`record_success` or
  :meth:`record_failure` once the attempt completes.
* Configuration arrives via
  :class:`app.infra.storage.oss_bucket_config.OssCircuitBreakerConfig`
  built by the YAML loader.

Not the place for:

* Cross-pod state replication (out of scope).
* Latency / quota-based decisions (out of scope; transient errors
  alone drive the breaker).
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from enum import Enum

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.infra.storage.oss_bucket_config import OssCircuitBreakerConfig

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)


class BreakerState(str, Enum):
    """Three-state breaker machine."""

    CLOSED = "closed"
    OPEN = "open"
    HALF_OPEN = "half_open"


@dataclass(slots=True)
class _BucketBreakerState:
    """In-process state for one bucket.

    The dataclass is mutable but only inside the breaker's lock; no
    external code holds a reference.
    """

    state: BreakerState = BreakerState.CLOSED
    consecutive_failures: int = 0
    opened_at_monotonic: float | None = None
    half_open_probe_budget: int = 0


@dataclass(slots=True)
class CircuitBreaker:
    """Thread-safe per-bucket circuit breaker.

    The same instance services every concurrent request inside one
    process. Synchronisation is a single ``threading.Lock`` because
    the critical sections are small (a handful of integer + enum
    assignments); contention is far below the cost of the wrapped
    OSS round-trip.
    """

    config: OssCircuitBreakerConfig
    _lock: threading.Lock = field(default_factory=threading.Lock, init=False, repr=False)
    _states: dict[str, _BucketBreakerState] = field(default_factory=dict, init=False, repr=False)

    def can_attempt(self, bucket_name: str) -> bool:
        """Return ``True`` when the failover decorator may try ``bucket_name``.

        * ``Closed``: always allowed.
        * ``Open``: allowed only after ``open_seconds`` elapsed; the
          breaker transitions to ``HalfOpen`` and grants up to
          ``half_open_probe_count`` probe attempts before deciding.
        * ``HalfOpen``: allowed while probe budget remains; each
          ``can_attempt`` call decrements the budget so concurrent
          requests do not all flood the upstream during a probe.
        """
        with self._lock:
            state = self._states.setdefault(bucket_name, _BucketBreakerState())
            if state.state is BreakerState.CLOSED:
                return True
            if state.state is BreakerState.OPEN:
                if state.opened_at_monotonic is None:
                    state.opened_at_monotonic = time.monotonic()
                elapsed = time.monotonic() - state.opened_at_monotonic
                if elapsed < self.config.open_seconds:
                    return False
                state.state = BreakerState.HALF_OPEN
                state.half_open_probe_budget = self.config.half_open_probe_count
                state.opened_at_monotonic = None
                logger.info(
                    "oss_breaker transitioning bucket=%s open->half_open probe_budget=%d",
                    bucket_name,
                    state.half_open_probe_budget,
                )
            if state.state is BreakerState.HALF_OPEN:
                if state.half_open_probe_budget <= 0:
                    return False
                state.half_open_probe_budget -= 1
                return True
            return False

    def record_success(self, bucket_name: str) -> None:
        """Record a successful upload, possibly closing the breaker."""
        with self._lock:
            state = self._states.setdefault(bucket_name, _BucketBreakerState())
            previous = state.state
            state.state = BreakerState.CLOSED
            state.consecutive_failures = 0
            state.opened_at_monotonic = None
            state.half_open_probe_budget = 0
            if previous is not BreakerState.CLOSED:
                logger.info(
                    "oss_breaker transitioning bucket=%s %s->closed",
                    bucket_name,
                    previous.value,
                )

    def record_failure(self, bucket_name: str) -> None:
        """Record a failed upload; trip the breaker on threshold."""
        with self._lock:
            state = self._states.setdefault(bucket_name, _BucketBreakerState())
            previous = state.state
            if previous is BreakerState.HALF_OPEN:
                state.state = BreakerState.OPEN
                state.opened_at_monotonic = time.monotonic()
                state.half_open_probe_budget = 0
                logger.warning(
                    "oss_breaker transitioning bucket=%s half_open->open",
                    bucket_name,
                )
                return
            state.consecutive_failures += 1
            if state.consecutive_failures >= self.config.failure_threshold:
                state.state = BreakerState.OPEN
                state.opened_at_monotonic = time.monotonic()
                state.half_open_probe_budget = 0
                logger.warning(
                    "oss_breaker transitioning bucket=%s %s->open "
                    "consecutive_failures=%d threshold=%d",
                    bucket_name,
                    previous.value,
                    state.consecutive_failures,
                    self.config.failure_threshold,
                )

    def snapshot_state(self, bucket_name: str) -> BreakerState:
        """Expose the current state for tests + diagnostics only.

        Production code MUST consult :meth:`can_attempt`; reading the
        state alone is racy because the breaker may transition
        between the read and the would-be attempt.
        """
        with self._lock:
            state = self._states.get(bucket_name)
            return state.state if state is not None else BreakerState.CLOSED


__all__ = [
    "BreakerState",
    "CircuitBreaker",
]
