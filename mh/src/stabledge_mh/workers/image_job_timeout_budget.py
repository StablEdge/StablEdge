"""Start-up check of the image job timeout ordering (0.4.5).

The async image path nests four time limits. They only behave as
designed when each one is strictly shorter than the next:

``per-call image request timeout`` (every ``*image_request_timeout_seconds``
setting; default 900)
  < ``IMAGE_JOB_PROVIDER_TIMEOUT_SECONDS`` (worker outer ``wait_for``;
  default 1020)
  < ``IMAGE_JOB_LOCK_TTL_SECONDS`` (default 1200)
  and < ``IMAGE_JOB_RECLAIM_MIN_IDLE_MS`` / 1000 (default 1200).

* request >= worker: the worker cancels the call before the provider
  timeout fires, so the job ends as ``PROVIDER_CALL_FAILED`` / 504
  instead of ``PROVIDER_TIMEOUT``.
* worker >= lock TTL / reclaim idle: another worker may reclaim the
  message while the first one is still inside the provider call, which
  can execute (and bill) the same job twice.

A violation is logged at ERROR level instead of aborting start-up on
purpose: a mis-ordered budget degrades error semantics but every job
still reaches a terminal state, whereas refusing to start would stop
the whole image queue -- and an upgrade that kept an explicit old env
override (e.g. the pre-0.4.5 ``IMAGE_JOB_PROVIDER_TIMEOUT_SECONDS=900``)
would crash-loop the worker. The ERROR line is the operator signal.

The request-timeout side is discovered generically (every settings
attribute ending in ``image_request_timeout_seconds``) so the check
never names a specific provider. Model-level SQL
``extra_config.timeout_seconds`` overrides are not visible here and are
not checked.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_TIMEOUT_SECONDS,
    IMAGE_JOB_DEFAULT_LOCK_TTL_SECONDS,
    IMAGE_JOB_DEFAULT_PROVIDER_TIMEOUT_SECONDS,
    IMAGE_JOB_DEFAULT_RECLAIM_MIN_IDLE_MS,
    IMAGE_JOB_WORKER_LOGGER,
)

_logger = logging.getLogger(IMAGE_JOB_WORKER_LOGGER)

# Settings attributes whose name ends with this suffix are per-call
# image provider request timeouts (generic + provider-specific knobs).
_REQUEST_TIMEOUT_SUFFIX: str = "image_request_timeout_seconds"

EVENT_TIMEOUT_BUDGET_INVALID: str = "image_job_timeout_budget_invalid"


@dataclass(frozen=True, slots=True)
class ImageJobTimeoutBudget:
    """Resolved timeout values (seconds) relevant to one worker process.

    :ivar request_timeouts: ``settings attribute -> seconds`` for every
        per-call image request timeout knob.
    :ivar provider_timeout_seconds: worker outer ``wait_for`` budget.
    :ivar lock_ttl_seconds: per-job lock TTL.
    :ivar reclaim_min_idle_seconds: ``XAUTOCLAIM`` min idle, in seconds.
    """

    provider_timeout_seconds: float
    lock_ttl_seconds: float
    reclaim_min_idle_seconds: float
    request_timeouts: dict[str, float] = field(default_factory=dict)

    @property
    def max_request_timeout_seconds(self) -> float:
        if not self.request_timeouts:
            return float(DEFAULT_IMAGE_TIMEOUT_SECONDS)
        return max(self.request_timeouts.values())

    def violations(self) -> list[str]:
        """Human-readable description of every broken ordering rule."""
        problems: list[str] = []
        for name, value in sorted(self.request_timeouts.items()):
            if value >= self.provider_timeout_seconds:
                problems.append(
                    f"{name}={value:g}s must be < image_job_provider_timeout_seconds="
                    f"{self.provider_timeout_seconds:g}s"
                )
        if self.provider_timeout_seconds >= self.lock_ttl_seconds:
            problems.append(
                f"image_job_provider_timeout_seconds={self.provider_timeout_seconds:g}s "
                f"must be < image_job_lock_ttl_seconds={self.lock_ttl_seconds:g}s"
            )
        if self.provider_timeout_seconds >= self.reclaim_min_idle_seconds:
            problems.append(
                f"image_job_provider_timeout_seconds={self.provider_timeout_seconds:g}s "
                f"must be < image_job_reclaim_min_idle_ms/1000="
                f"{self.reclaim_min_idle_seconds:g}s"
            )
        return problems


def _positive_number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return float(value) if value > 0 else None


def budget_from_settings(settings: Any) -> ImageJobTimeoutBudget:
    """Read the timeout budget from a settings object (or test stub)."""
    request_timeouts: dict[str, float] = {}
    for name in dir(settings):
        if name.startswith("_") or not name.endswith(_REQUEST_TIMEOUT_SUFFIX):
            continue
        value = _positive_number(getattr(settings, name, None))
        if value is not None:
            request_timeouts[name] = value
    provider_timeout = _positive_number(
        getattr(settings, "image_job_provider_timeout_seconds", None)
    )
    lock_ttl = _positive_number(getattr(settings, "image_job_lock_ttl_seconds", None))
    reclaim_ms = _positive_number(getattr(settings, "image_job_reclaim_min_idle_ms", None))
    return ImageJobTimeoutBudget(
        provider_timeout_seconds=(
            provider_timeout or float(IMAGE_JOB_DEFAULT_PROVIDER_TIMEOUT_SECONDS)
        ),
        lock_ttl_seconds=lock_ttl or float(IMAGE_JOB_DEFAULT_LOCK_TTL_SECONDS),
        reclaim_min_idle_seconds=(reclaim_ms or float(IMAGE_JOB_DEFAULT_RECLAIM_MIN_IDLE_MS))
        / 1000.0,
        request_timeouts=request_timeouts,
    )


def check_image_job_timeout_budget(
    settings: Any,
    *,
    logger: logging.Logger | None = None,
) -> list[str]:
    """Log an ERROR per broken ordering rule; never raises.

    :return: the violation descriptions (empty when the budget is valid).
    """
    log = logger or _logger
    budget = budget_from_settings(settings)
    problems = budget.violations()
    for problem in problems:
        log.error(
            EVENT_TIMEOUT_BUDGET_INVALID + " %s (expected request < worker < lock_ttl "
            "and < reclaim_idle; worker keeps running)",
            problem,
        )
    if not problems:
        log.info(
            "image_job timeout budget ok max_request=%gs worker=%gs lock_ttl=%gs reclaim_idle=%gs",
            budget.max_request_timeout_seconds,
            budget.provider_timeout_seconds,
            budget.lock_ttl_seconds,
            budget.reclaim_min_idle_seconds,
        )
    return problems


__all__ = [
    "EVENT_TIMEOUT_BUDGET_INVALID",
    "ImageJobTimeoutBudget",
    "budget_from_settings",
    "check_image_job_timeout_budget",
]
