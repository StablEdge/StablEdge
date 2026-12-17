"""Transparent retry for unified Messages streams that die before the first event.

Background: ~0.1% of production ``/v1/messages`` streams lose the upstream
connection (``httpx.RemoteProtocolError: incomplete chunked read``) after the
HTTP stream was established. When that happens **before any upstream event was
handed to the downstream SSE writer**, nothing observable has been sent yet
(heartbeat ``ping`` frames carry no business data), so the gateway can reopen
the upstream stream — optionally on the next key — without the caller noticing.

How often and how patiently it reopens is a :class:`PrefirstRetryPolicy`
built from the ``MESSAGES_STREAM_PREFIRST_*`` settings by the composition root
(retry count, per-retry backoff list, jitter ratio). The count is additionally
capped by the request's cumulative key-attempt budget; the stricter bound wins.
The backoff ``sleep`` runs inside the generator that ``iter_with_heartbeat``
pumps from a background task, so downstream ``ping`` frames keep flowing while
the gateway waits.

Decision point: :func:`iter_with_prefirst_retry` wraps the attempt's event
iterator *below* ``iter_with_heartbeat``. Every item it yields is forwarded
verbatim as one ``data:`` frame by the caller, so "this wrapper has yielded an
item" is exactly "a business event has been (or is about to be) written
downstream". Once that happens the wrapper never retries again.

Billing: each attempt owns its own usage sink. The wrapper swaps
:attr:`PrefirstRetryState.current` on retry, so the caller's ``finally`` only
ever settles the usage of the last attempt — the discarded attempt is never
billed and never merged.

Idempotency: claims live at the route layer, before the service is invoked;
the retry stays inside the single generator returned to the route, so the
claim / ``complete_stream`` transition happens exactly once.
"""

from __future__ import annotations

import asyncio
import contextlib
import random
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field, replace
from datetime import datetime

from stabledge_mh.application.commands.messages_create_command import MessagesCreateCommand
from stabledge_mh.application.services.upstream_quota_failover import (
    is_quota_exhausted_error,
    quota_exhausted_stream_exception,
    record_quota_exhausted,
)
from stabledge_mh.config.constants import (
    MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_JITTER_RATIO,
    MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_MS,
    MESSAGES_STREAM_PREFIRST_DEFAULT_MAX_RETRIES,
    MESSAGES_STREAM_PREFIRST_NON_RETRYABLE_EXCEPTIONS,
    MESSAGES_STREAM_PREFIRST_RETRYABLE_EXCEPTIONS,
)
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.models.messages_request import MessagesRequest
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.services.model_registry_service import RegisteredModel
from stabledge_mh.services.text_pricing_calculator import TextPricingRequestContext
from stabledge_mh.services.upstream_attempt_limits import remaining_key_attempts

# Same namespace as the Messages application service so production greps on
# ``model_hub.messages`` pick up retry lines next to the provider call lines.
logger = get_logger("model_hub.messages")

_USAGE_KEY_TOTAL = "total_tokens"
_MS_PER_SECOND = 1000.0

SleepFn = Callable[[float], Awaitable[None]]
"""Awaitable sleeper taking seconds (``asyncio.sleep`` in production)."""

UniformFn = Callable[[float, float], float]
"""``uniform(a, b)`` random source (``random.Random.uniform`` signature)."""


@dataclass(frozen=True)
class PrefirstRetryPolicy:
    """How many times and how patiently a pre-first-event drop is replayed.

    Production instances come from the ``MESSAGES_STREAM_PREFIRST_*`` settings
    (see ``app/api/dependencies/stream_retry_policy.py``); the no-argument defaults
    mirror the settings defaults so a service built without DI behaves the same.

    :ivar max_retries: transparent retries allowed (``0`` disables the feature).
    :ivar backoff_ms: base wait before the n-th retry is ``backoff_ms[n - 1]``;
        retries past the end reuse the last value; ``()`` means no wait.
    :ivar jitter_ratio: actual wait is ``base * uniform(1 - r, 1 + r)``.
    :ivar sleep: injected sleeper (seconds); tests pass a recorder.
    :ivar random_uniform: injected ``uniform(a, b)``; tests pin the jitter.
    """

    max_retries: int = MESSAGES_STREAM_PREFIRST_DEFAULT_MAX_RETRIES
    backoff_ms: tuple[int, ...] = MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_MS
    jitter_ratio: float = MESSAGES_STREAM_PREFIRST_DEFAULT_BACKOFF_JITTER_RATIO
    sleep: SleepFn = field(default=asyncio.sleep, compare=False, repr=False)
    random_uniform: UniformFn = field(
        default_factory=lambda: random.Random().uniform, compare=False, repr=False
    )

    def without_retries(self) -> PrefirstRetryPolicy:
        """Same policy with the replay disabled (MCP orchestration streams)."""
        return replace(self, max_retries=0)

    def base_backoff_ms(self, retry_number: int) -> int:
        """Configured wait before the ``retry_number``-th retry (1-based), before jitter."""
        if not self.backoff_ms or retry_number < 1:
            return 0
        return self.backoff_ms[min(retry_number, len(self.backoff_ms)) - 1]

    def backoff_seconds(self, retry_number: int) -> float:
        """Jittered wait before the ``retry_number``-th retry, in seconds (``>= 0``)."""
        base_ms = self.base_backoff_ms(retry_number)
        if base_ms <= 0:
            return 0.0
        factor = 1.0
        if self.jitter_ratio > 0:
            factor = self.random_uniform(1.0 - self.jitter_ratio, 1.0 + self.jitter_ratio)
        return max(0.0, base_ms * factor) / _MS_PER_SECOND


@dataclass
class StreamAttempt:
    """One established upstream stream and the usage sink its adapter fills."""

    events: AsyncIterator[str]
    usage: dict[str, int]
    credential: ProviderCredential | None = None

    @property
    def key_id(self) -> str | None:
        """Key id of the credential that opened this stream (log field)."""
        return self.credential.key_id if self.credential is not None else None


@dataclass
class UnifiedStreamDispatch:
    """Per-request state shared by the key-failover dispatch and the SSE relay.

    ``key_attempts`` counts every credential tried across the initial dispatch
    and the transparent retry, so ``[HOP-TIMING] key_attempts`` reflects both.
    It is also the cumulative budget counter: together the dispatches may not
    exceed ``MAX_KEY_ATTEMPTS_PER_REQUEST`` (same-key reuse included).
    """

    command: MessagesCreateCommand
    model: RegisteredModel
    messages_request: MessagesRequest
    relay_context: RelayContext
    billing_at_utc: datetime
    pricing_context: TextPricingRequestContext | None
    keys: list[ProviderCredential] = field(default_factory=list)
    key_attempts: int = 0
    last_retryable_error: RetryableProviderException | None = None
    mcp_usage_recorded: bool = False
    # The single same-key retry after an upstream max_tokens rejection is spent (P-040b).
    max_tokens_retried: bool = False
    # key_id of every credential dispatched for this request (quota failover
    # never reuses one of them).
    attempted_key_ids: set[str] = field(default_factory=set)

    def attempts_remaining(self) -> int:
        """Upstream dispatches this request may still make (``0`` = budget spent)."""
        return remaining_key_attempts(self.key_attempts)


def retry_candidates(
    keys: list[ProviderCredential], used: ProviderCredential | None
) -> list[ProviderCredential]:
    """Keys to try on the transparent retry: the ones after ``used``, then ``used`` itself.

    Keys ahead of ``used`` already failed to open a stream for this request, so
    they are skipped; with a single key the retry reuses it.
    """
    if used is None:
        return list(keys)
    for position, candidate in enumerate(keys):
        if candidate is used:
            return [*keys[position + 1 :], used]
    return [used]


def quota_failover_candidates(
    keys: list[ProviderCredential], attempted_key_ids: set[str]
) -> list[ProviderCredential]:
    """Keys for a pre-first-event quota failover: those not yet tried, in order.

    Unlike :func:`retry_candidates` the used key is never appended again: an
    exhausted quota does not recover by reconnecting.
    """
    return [candidate for candidate in keys if candidate.key_id not in attempted_key_ids]


@dataclass(frozen=True)
class PrefirstRetryLogContext:
    """Identifiers attached to every retry log line (grep anchors in prod)."""

    provider: str
    model: str
    trace_id: str
    request_id: str


@dataclass
class PrefirstRetryState:
    """Mutable view of the attempt currently being forwarded.

    ``attempts`` counts upstream stream attempts (1 = no internal retry).
    ``internal_retried`` flips to ``True`` once a transparent retry has been
    dispatched; it is surfaced to DAB on terminal error frames.
    """

    current: StreamAttempt
    attempts: int = 1
    internal_retried: bool = False

    @property
    def usage(self) -> dict[str, int]:
        """Usage sink of the attempt whose events reach the client (billing source)."""
        return self.current.usage


ReopenStream = Callable[[], Awaitable[StreamAttempt | None]]


def is_prefirst_retryable(exc: BaseException) -> bool:
    """Whether ``exc`` qualifies for the transparent pre-first-event retry.

    Raw httpx transport errors qualify directly. A ``RetryableProviderException``
    qualifies only when an adapter wrapped such a transport error (``__cause__``),
    so provider-reported failures (overload, 5xx bodies) are never replayed here.
    """
    candidate: BaseException | None = exc
    if isinstance(exc, RetryableProviderException):
        candidate = exc.__cause__
    if candidate is None:
        return False
    if isinstance(candidate, MESSAGES_STREAM_PREFIRST_NON_RETRYABLE_EXCEPTIONS):
        return False
    return isinstance(candidate, MESSAGES_STREAM_PREFIRST_RETRYABLE_EXCEPTIONS)


async def _close_quietly(events: AsyncIterator[str]) -> None:
    """Release a dead attempt's generator (it normally already finished by raising)."""
    aclose = getattr(events, "aclose", None)
    if aclose is None:
        return
    with contextlib.suppress(Exception):
        await aclose()


async def iter_with_prefirst_retry(
    state: PrefirstRetryState,
    *,
    reopen: ReopenStream,
    policy: PrefirstRetryPolicy,
    log_context: PrefirstRetryLogContext,
    attempts_remaining: Callable[[], int] | None = None,
    reopen_after_quota: ReopenStream | None = None,
) -> AsyncIterator[str]:
    """Yield the current attempt's events, reopening on a pre-first-event drop.

    Before each reopen the wrapper waits ``policy.backoff_seconds(n)`` (after
    the dead attempt was released). Nothing has been yielded at that point and
    the wait runs inside the generator ``iter_with_heartbeat`` pumps from its
    background task, so heartbeat pings keep flowing; a client disconnect
    cancels the sleep (``CancelledError`` is not caught here).

    :param state: holds the first attempt; replaced in place on retry.
    :param reopen: dispatches a fresh upstream stream (key failover included);
        returns ``None`` when every candidate key failed before streaming.
    :param policy: retry count (``max_retries=0`` disables the feature),
        backoff schedule, jitter and the injected sleep / random hooks.
    :param log_context: identifiers for the WARNING emitted on retry.
    :param attempts_remaining: cumulative per-request attempt budget left
        (``MAX_KEY_ATTEMPTS_PER_REQUEST`` minus every dispatch so far); when it
        returns ``<= 0`` the drop is surfaced without a replay. ``None`` keeps
        only the ``policy.max_retries`` bound; otherwise the stricter of the
        two bounds wins.
    :param reopen_after_quota: dispatches a stream on a key this request has
        not tried yet after the current one reported an exhausted quota
        (``PROVIDER_QUOTA_EXHAUSTED``) before any event was yielded; ``None``
        when nothing is left. Shares ``attempts_remaining`` and does not
        consume ``policy.max_retries`` (that bound is for transport drops).
        ``None`` disables quota failover (MCP streams). Every quota hit cools
        the key down and logs a WARNING; when the stream cannot fail over
        (event already yielded, budget spent, no key left) the error surfaces
        as the non-retryable ``ProviderQuotaExhaustedException``.
    :raises Exception: the original upstream error when retry is not allowed or
        the reopen found no usable key; any error raised by ``reopen`` itself.
    """
    max_retries = policy.max_retries
    retries = 0
    forwarded_any = False
    while True:
        try:
            async for item in state.current.events:
                forwarded_any = True
                yield item
            return
        except Exception as exc:
            if is_quota_exhausted_error(exc):
                record_quota_exhausted(
                    exc,
                    provider=log_context.provider,
                    model=log_context.model,
                    key_id=state.current.key_id,
                    trace_id=log_context.trace_id,
                    request_id=log_context.request_id,
                )
                if (
                    forwarded_any
                    or reopen_after_quota is None
                    or (attempts_remaining is not None and attempts_remaining() <= 0)
                ):
                    raise quota_exhausted_stream_exception(exc) from exc
                discarded = state.current
                logger.warning(
                    "upstream quota exhausted before first event, failing over to next key "
                    "endpoint=messages stream=true provider=%s model=%s key_id=%s attempt=%d "
                    "trace_id=%s request_id=%s",
                    log_context.provider,
                    log_context.model,
                    discarded.key_id,
                    state.attempts + 1,
                    log_context.trace_id,
                    log_context.request_id,
                )
                await _close_quietly(discarded.events)
                reopened = await reopen_after_quota()
                if reopened is None:
                    raise quota_exhausted_stream_exception(exc) from exc
                state.attempts += 1
                state.internal_retried = True
                state.current = reopened
                continue
            if forwarded_any or retries >= max_retries or not is_prefirst_retryable(exc):
                raise
            if attempts_remaining is not None and attempts_remaining() <= 0:
                logger.warning(
                    "provider stream dropped before first event, attempt budget exhausted, "
                    "not retrying endpoint=messages stream=true provider=%s model=%s "
                    "key_id=%s attempt=%d err_type=%s trace_id=%s request_id=%s",
                    log_context.provider,
                    log_context.model,
                    state.current.key_id,
                    state.attempts,
                    type(exc).__name__,
                    log_context.trace_id,
                    log_context.request_id,
                )
                raise
            retries += 1
            discarded = state.current
            backoff_seconds = policy.backoff_seconds(retries)
            logger.warning(
                "provider stream dropped before first event, retrying transparently "
                "endpoint=messages stream=true provider=%s model=%s key_id=%s attempt=%d "
                "max_attempts=%d backoff_ms=%d discarded_usage_total=%d err_type=%s err=%r "
                "trace_id=%s request_id=%s",
                log_context.provider,
                log_context.model,
                discarded.key_id,
                state.attempts + 1,
                1 + max_retries,
                round(backoff_seconds * _MS_PER_SECOND),
                int(discarded.usage.get(_USAGE_KEY_TOTAL, 0) or 0),
                type(exc).__name__,
                exc,
                log_context.trace_id,
                log_context.request_id,
            )
            await _close_quietly(discarded.events)
            if backoff_seconds > 0:
                await policy.sleep(backoff_seconds)
            state.attempts += 1
            state.internal_retried = True
            reopened = await reopen()
            if reopened is None:
                # Every candidate key failed to reopen: surface the original
                # drop (its frame then reports internal_retried=true).
                raise exc
            state.current = reopened


__all__ = [
    "PrefirstRetryLogContext",
    "PrefirstRetryPolicy",
    "PrefirstRetryState",
    "ReopenStream",
    "SleepFn",
    "StreamAttempt",
    "UnifiedStreamDispatch",
    "UniformFn",
    "is_prefirst_retryable",
    "iter_with_prefirst_retry",
    "quota_failover_candidates",
    "retry_candidates",
]
