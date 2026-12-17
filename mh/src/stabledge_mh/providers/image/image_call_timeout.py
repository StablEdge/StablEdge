"""Provider-neutral transport-error policy for image provider calls.

Every image provider adapter routes its upstream HTTP / SDK call through
this module so the retry and timeout semantics are identical for all
vendors (0.4.5). The module owns three things:

1. **Transport-error classification** (:func:`classify_transport_error`):

   * ``NOT_DELIVERED`` -- the request certainly never reached the
     upstream (connect error / connect timeout / pool timeout / proxy
     error / unsupported protocol). Safe to retry in place and to fail
     over to another credential.
   * ``MAYBE_DELIVERED`` -- the request may already have been accepted
     (read / write timeout, remote protocol error, read / write error,
     the per-call total budget expiring, ...). Retrying could generate
     -- and bill -- the image twice, so the call fails with
     ``PROVIDER_TIMEOUT`` (:class:`ProviderTimeoutException`, a
     non-retryable exception: the application-service failover loop
     stops instead of trying the next key).

   Any other ``httpx.HTTPError`` not listed as ``NOT_DELIVERED`` is
   treated as ``MAYBE_DELIVERED`` on purpose: double billing is the
   expensive failure mode.

2. **Per-call total budget** (:func:`call_with_total_timeout`): httpx
   timeouts are per phase (connect / read / write / pool), so a slow
   trickle of bytes can keep one call alive far beyond the configured
   value. Every single upstream attempt is additionally wrapped in
   ``asyncio.wait_for``; when that budget expires the call fails with
   ``PROVIDER_TIMEOUT`` as well. The budget value is the model's
   ``timeout_seconds`` (SQL ``extra_config.timeout_seconds`` -> settings
   -> :data:`DEFAULT_IMAGE_TIMEOUT_SECONDS`).

3. **Bounded in-place retries** (:func:`send_with_image_retries`) for
   transient HTTP statuses (``429`` / ``5xx``) and ``NOT_DELIVERED``
   transport errors. Behaviour for statuses is unchanged from the
   historical per-provider helpers.

Nothing in this module may branch on a specific provider: callers pass
a free-form ``provider_label`` that is only used in log lines.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import Enum
from typing import TypeVar

import httpx

from stabledge_mh.config.constants import DEFAULT_IMAGE_TIMEOUT_SECONDS, IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.exceptions.retryable import (
    ProviderTimeoutException,
    RetryableProviderException,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

_T = TypeVar("_T")

# ── Public retry policy constants (shared by every image provider) ─────────
RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({429, 500, 502, 503, 504})
BASE_DELAY_SEC: float = 1.0
MAX_DELAY_SEC: float = 30.0

# How many ``__cause__`` links :func:`classify_transport_error` follows
# when an SDK wraps the underlying httpx exception.
_MAX_CAUSE_DEPTH: int = 5


class TransportDelivery(str, Enum):
    """Whether a failed upstream call may have reached the provider."""

    NOT_DELIVERED = "not_delivered"
    MAYBE_DELIVERED = "maybe_delivered"


# Errors raised before any request byte can have been accepted upstream.
_NOT_DELIVERED_ERRORS: tuple[type[BaseException], ...] = (
    httpx.ConnectError,
    httpx.ConnectTimeout,
    httpx.PoolTimeout,
    httpx.ProxyError,
    httpx.UnsupportedProtocol,
)


@dataclass(frozen=True, slots=True)
class ImageCallLabels:
    """Log-only labels describing one upstream call.

    :ivar provider_label: free-form provider tag used in log lines only.
    :ivar operation: ``generate`` / ``edit``.
    :ivar target_label: deployment / model / URL label for log lines.
    """

    provider_label: str
    operation: str
    target_label: str


def classify_transport_error(exc: BaseException) -> TransportDelivery | None:
    """Classify a transport-layer failure; ``None`` for non-transport errors.

    Follows explicit ``__cause__`` chaining so SDKs that wrap httpx
    exceptions are classified by the underlying transport error.
    """
    current: BaseException | None = exc
    depth = 0
    while current is not None and depth <= _MAX_CAUSE_DEPTH:
        if isinstance(current, _NOT_DELIVERED_ERRORS):
            return TransportDelivery.NOT_DELIVERED
        if isinstance(current, (httpx.HTTPError, TimeoutError)):
            return TransportDelivery.MAYBE_DELIVERED
        current = current.__cause__
        depth += 1
    return None


def operation_label_for(capability: RouteCapabilityEnum) -> str:
    """Log-only ``generate`` / ``edit`` label for :class:`ImageCallLabels`."""
    return "edit" if capability == RouteCapabilityEnum.IMAGE_EDIT else "generate"


def first_failure_preferring_timeout(failures: list[BaseException]) -> BaseException:
    """Pick the exception to surface when every fan-out sub-call failed.

    ``PROVIDER_TIMEOUT`` wins: at least one sub-call may have been
    delivered (and billed), so the caller must not fail over to another
    credential. Otherwise the first failure is returned.
    """
    for failure in failures:
        if isinstance(failure, ProviderTimeoutException):
            return failure
    return failures[0]


def resolve_call_timeout_seconds(
    timeout_seconds: float | int | None,
    *,
    fallback_seconds: float | int | None = None,
) -> float:
    """Return the per-call total budget in seconds.

    Precedence: the model's ``timeout_seconds`` (``RelayContext``) ->
    the adapter's configured fallback -> :data:`DEFAULT_IMAGE_TIMEOUT_SECONDS`.
    Non-positive values are skipped.
    """
    for candidate in (timeout_seconds, fallback_seconds):
        if candidate is not None and candidate > 0:
            return float(candidate)
    return float(DEFAULT_IMAGE_TIMEOUT_SECONDS)


def build_provider_timeout(
    *,
    labels: ImageCallLabels,
    cause: BaseException,
    elapsed_seconds: float,
    timeout_seconds: float,
) -> ProviderTimeoutException:
    """Build the ``PROVIDER_TIMEOUT`` exception for a maybe-delivered call."""
    logger.warning(
        "image provider call may have been delivered; not retrying "
        "provider=%s op=%s target=%s error_type=%s elapsed=%.2fs timeout=%.0fs",
        labels.provider_label,
        labels.operation,
        labels.target_label,
        cause.__class__.__name__,
        elapsed_seconds,
        timeout_seconds,
    )
    return ProviderTimeoutException(
        message=(
            f"{labels.provider_label} image call may have been delivered "
            f"({cause.__class__.__name__}) after {elapsed_seconds:.2f}s "
            f"(timeout={timeout_seconds:.0f}s): {cause}"
        ),
        elapsed_seconds=elapsed_seconds,
        timeout_seconds=timeout_seconds,
        upstream_error={
            "transport_error_type": cause.__class__.__name__,
            "upstream_may_have_billed": True,
        },
    )


def provider_timeout_or_none(
    exc: BaseException,
    *,
    labels: ImageCallLabels,
    elapsed_seconds: float,
    timeout_seconds: float,
) -> ProviderTimeoutException | None:
    """Return ``PROVIDER_TIMEOUT`` when ``exc`` may have been delivered.

    For adapters without an in-place retry loop (SDK-style calls): call
    this before the vendor-specific exception mapper and raise the
    result when it is not ``None``.
    """
    if classify_transport_error(exc) is TransportDelivery.MAYBE_DELIVERED:
        return build_provider_timeout(
            labels=labels,
            cause=exc,
            elapsed_seconds=elapsed_seconds,
            timeout_seconds=timeout_seconds,
        )
    return None


async def call_with_total_timeout(
    send: Callable[[], Awaitable[_T]],
    *,
    total_timeout_seconds: float,
    labels: ImageCallLabels,
) -> _T:
    """Await one upstream attempt under a hard wall-clock budget.

    :raises ProviderTimeoutException: when the budget expires (the
        request may already be processing upstream).
    """
    started = time.monotonic()
    try:
        return await asyncio.wait_for(send(), timeout=total_timeout_seconds)
    except TimeoutError as exc:
        raise build_provider_timeout(
            labels=labels,
            cause=exc,
            elapsed_seconds=time.monotonic() - started,
            timeout_seconds=total_timeout_seconds,
        ) from exc


def retry_delay_seconds(attempt: int, *, retry_after: float | None) -> float:
    """Exponential backoff capped at :data:`MAX_DELAY_SEC`; honours ``Retry-After``."""
    if retry_after is not None:
        return min(MAX_DELAY_SEC, max(0.0, retry_after))
    return min(MAX_DELAY_SEC, BASE_DELAY_SEC * (2**attempt))


def parse_retry_after(value: str | None) -> float | None:
    """Parse a numeric ``Retry-After`` header (HTTP-date falls back to backoff)."""
    if not value:
        return None
    try:
        return float(value.strip())
    except (TypeError, ValueError):
        return None


async def send_with_image_retries(
    *,
    send: Callable[[], Awaitable[httpx.Response]],
    max_retries: int,
    total_timeout_seconds: float,
    labels: ImageCallLabels,
    sleep: Callable[[float], Awaitable[None]] | None = None,
) -> httpx.Response:
    """Run ``send`` with bounded retries and the shared timeout semantics.

    :param send: zero-arg coroutine factory issuing one upstream POST.
    :param max_retries: *additional* attempts after the first (clamped
        to ``>= 0``); only ``429`` / ``5xx`` and ``NOT_DELIVERED``
        transport errors consume it.
    :param total_timeout_seconds: hard wall-clock budget per attempt.
    :param labels: log-only labels.
    :param sleep: optional backoff sleeper (defaults to ``asyncio.sleep``).
    :return: the last ``httpx.Response`` (the adapter classifies non-200).
    :raises ProviderTimeoutException: on a ``MAYBE_DELIVERED`` failure
        or when the per-attempt budget expires (never retried).
    :raises RetryableProviderException: when every attempt failed with a
        ``NOT_DELIVERED`` transport error (the failover loop may move on
        to the next credential).
    """
    sleeper = sleep or asyncio.sleep
    max_retries = max(0, max_retries)
    last_response: httpx.Response | None = None
    for attempt in range(max_retries + 1):
        started = time.monotonic()
        try:
            response = await call_with_total_timeout(
                send,
                total_timeout_seconds=total_timeout_seconds,
                labels=labels,
            )
        except httpx.HTTPError as exc:
            if classify_transport_error(exc) is not TransportDelivery.NOT_DELIVERED:
                raise build_provider_timeout(
                    labels=labels,
                    cause=exc,
                    elapsed_seconds=time.monotonic() - started,
                    timeout_seconds=total_timeout_seconds,
                ) from exc
            if attempt < max_retries:
                delay = retry_delay_seconds(attempt, retry_after=None)
                logger.warning(
                    "%s image retry transport error op=%s target=%s "
                    "error_type=%s attempt=%d/%d retry_in=%.2fs",
                    labels.provider_label,
                    labels.operation,
                    labels.target_label,
                    exc.__class__.__name__,
                    attempt + 1,
                    max_retries + 1,
                    delay,
                )
                await sleeper(delay)
                continue
            logger.exception(
                "%s image retry exhausted op=%s target=%s attempts=%d",
                labels.provider_label,
                labels.operation,
                labels.target_label,
                attempt + 1,
            )
            raise RetryableProviderException(
                message=(
                    f"{labels.provider_label} image transport error after "
                    f"{attempt + 1} attempts: {exc}"
                ),
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED,
            ) from exc

        last_response = response
        if response.status_code in RETRYABLE_STATUS_CODES and attempt < max_retries:
            retry_after = parse_retry_after(response.headers.get("Retry-After"))
            delay = retry_delay_seconds(attempt, retry_after=retry_after)
            logger.warning(
                "%s image retry status op=%s target=%s status=%d attempt=%d/%d retry_in=%.2fs",
                labels.provider_label,
                labels.operation,
                labels.target_label,
                response.status_code,
                attempt + 1,
                max_retries + 1,
                delay,
            )
            await sleeper(delay)
            continue
        return response

    assert last_response is not None
    return last_response


__all__ = [
    "BASE_DELAY_SEC",
    "MAX_DELAY_SEC",
    "RETRYABLE_STATUS_CODES",
    "ImageCallLabels",
    "TransportDelivery",
    "build_provider_timeout",
    "call_with_total_timeout",
    "classify_transport_error",
    "first_failure_preferring_timeout",
    "operation_label_for",
    "parse_retry_after",
    "provider_timeout_or_none",
    "resolve_call_timeout_seconds",
    "retry_delay_seconds",
    "send_with_image_retries",
]
