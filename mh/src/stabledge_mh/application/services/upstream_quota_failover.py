"""Application-layer handling of ``PROVIDER_QUOTA_EXHAUSTED`` during key failover.

Every LLM ``error_mapping`` classifies an exhausted upstream quota / balance as
a *retryable* ``PROVIDER_QUOTA_EXHAUSTED`` (see
``app/providers/llm/upstream_quota_policy.py``) so the failover loops move on
to the next credential. This module owns the three things the loops do with it:

* :func:`record_quota_exhausted` -- per hit: put the key into the process-local
  cooldown (``app/services/upstream_quota_key_cooldown.py``) and log one
  WARNING with the matched rule category (never the raw upstream message);
* :func:`exhausted_failover_exception` -- non-stream exit once every candidate
  failed: an exhausted quota becomes ``ProviderException`` with HTTP 503 instead
  of leaking the upstream status (402) as the gateway status;
* :func:`quota_exhausted_stream_exception` -- stream exit: the non-retryable
  :class:`ProviderQuotaExhaustedException` so the SSE error frame says
  ``retryable=false`` while keeping the upstream status on ``status_code``.
"""

from __future__ import annotations

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    ProviderQuotaExhaustedException,
    RetryableProviderException,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.upstream_quota_policy import match_quota_rule_for_payload
from stabledge_mh.services.upstream_quota_key_cooldown import (
    UpstreamQuotaKeyCooldown,
    get_upstream_quota_key_cooldown,
)

logger = get_logger("model_hub.upstream_quota")

# Gateway-facing status of an exhausted-candidates exit (registered for
# ``PROVIDER_QUOTA_EXHAUSTED`` in ``app/api/error_handlers.py`` as well).
QUOTA_EXHAUSTED_GATEWAY_STATUS = 503
# Rule label when the mapping classified the error but the payload left on the
# exception no longer shows which rule matched (e.g. SDK-only text).
_RULE_CLASSIFIED = "classified"


def is_quota_exhausted_error(exc: BaseException | None) -> bool:
    """Whether ``exc`` carries ``ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED``."""
    if exc is None:
        return False
    return str(getattr(exc, "code", "")) == ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED.value


def _upstream_status(exc: BaseException) -> int | None:
    """Upstream HTTP status of a provider exception (``None`` when unknown)."""
    raw = getattr(exc, "upstream_status_code", None)
    if not isinstance(raw, int):
        raw = getattr(exc, "status_code", None)
    return raw if isinstance(raw, int) and not isinstance(raw, bool) else None


def _matched_rule(exc: BaseException) -> str:
    """Rule category for the log line (never the upstream message itself)."""
    upstream_error = getattr(exc, "upstream_error", None)
    rule = match_quota_rule_for_payload(
        upstream_error if isinstance(upstream_error, dict) else None,
        status_code=_upstream_status(exc),
    )
    return rule.value if rule is not None else _RULE_CLASSIFIED


def record_quota_exhausted(
    exc: BaseException,
    *,
    provider: str,
    model: str,
    key_id: str | None,
    trace_id: str,
    request_id: str,
    cooldown: UpstreamQuotaKeyCooldown | None = None,
) -> None:
    """Cool ``key_id`` down and log the hit (no-op for non-quota errors).

    :param exc: the per-key failure raised by the adapter.
    :param provider: provider value (log field).
    :param model: requested model id (log field).
    :param key_id: credential that hit the exhausted quota.
    :param trace_id: request trace id (log field).
    :param request_id: request id (log field).
    :param cooldown: cooldown table; ``None`` uses the process-wide one.
    """
    if not is_quota_exhausted_error(exc):
        return
    table = cooldown if cooldown is not None else get_upstream_quota_key_cooldown()
    table.mark(key_id)
    logger.warning(
        "upstream quota exhausted provider=%s model=%s key_id=%s status_code=%s rule=%s "
        "cooldown_seconds=%s trace_id=%s request_id=%s",
        provider,
        model,
        key_id,
        _upstream_status(exc),
        _matched_rule(exc),
        table.cooldown_seconds,
        trace_id,
        request_id,
    )


def exhausted_failover_exception(
    last_error: RetryableProviderException,
    *,
    include_upstream_error: bool = True,
) -> ProviderException:
    """Exception raised once every failover candidate failed retryably.

    Same shape as the historical exits (message / code / upstream_error of the
    last attempt) except that an exhausted quota answers HTTP 503 instead of
    the upstream status.

    :param last_error: last retryable failure of the loop.
    :param include_upstream_error: keep ``upstream_error`` on the result
        (some endpoints historically omit it).
    """
    upstream_error = last_error.upstream_error if include_upstream_error else None
    code = ErrorCodeEnum(last_error.code)
    status_code = (
        QUOTA_EXHAUSTED_GATEWAY_STATUS
        if code is ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED
        else last_error.status_code
    )
    return ProviderException(
        message=last_error.message,
        code=code,
        status_code=status_code,
        upstream_error=upstream_error,
    )


def quota_exhausted_stream_exception(exc: BaseException) -> ProviderQuotaExhaustedException:
    """Non-retryable terminal form of a quota failure on an open stream."""
    message = getattr(exc, "message", None)
    upstream_error = getattr(exc, "upstream_error", None)
    return ProviderQuotaExhaustedException(
        message if isinstance(message, str) and message else str(exc),
        upstream_status_code=_upstream_status(exc),
        upstream_error=upstream_error if isinstance(upstream_error, dict) else None,
    )


__all__ = [
    "QUOTA_EXHAUSTED_GATEWAY_STATUS",
    "exhausted_failover_exception",
    "is_quota_exhausted_error",
    "quota_exhausted_stream_exception",
    "record_quota_exhausted",
]
