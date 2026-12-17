"""Application-layer handling of ``CONTEXT_LENGTH_EXCEEDED`` (0.4.7 batch 4).

Adapters classify an oversized request by their own status tables, so the
same upstream answer used to arrive as ``VALIDATION_ERROR``,
``PROVIDER_RESPONSE_INCOMPLETE`` or the retryable ``PROVIDER_CALL_FAILED``
(the last one made every key receive the same oversized payload). The key
failover loops call :func:`context_length_exceeded_exception` on every
provider failure **before** deciding whether to try the next key; a hit is
the non-retryable :class:`ContextLengthExceededException` (HTTP 400).

Recognition is the generic rule table of
``app/providers/llm/context_length_policy.py``; nothing here names a vendor.

``upstream_error`` of the new exception keeps the upstream payload and adds
the diagnostic keys agreed with the desktop and DAB, each only when known:

* ``original_error_code`` -- upstream ``error.code`` (else ``error.type``);
* ``context_window_tokens`` -- the model's configured context window, else the
  window the upstream stated in its answer;
* ``upstream_context_window_tokens`` -- the window the upstream stated (generic
  key / message-pattern table in ``app/config/constants.py``);
* ``estimated_tokens`` -- the gateway's request-side estimate;
* ``model`` -- the requested model id.

:func:`rewrite_context_length_error_event` does the same for an upstream SSE
``error`` event that an adapter forwards untouched.
"""

from __future__ import annotations

import json
from typing import Any

from stabledge_mh.config.constants import (
    CONTEXT_LENGTH_EXCEEDED_HTTP_STATUS,
    CONTEXT_LENGTH_KEY_CONTEXT_WINDOW_TOKENS,
    CONTEXT_LENGTH_KEY_ESTIMATED_TOKENS,
    CONTEXT_LENGTH_KEY_MODEL,
    CONTEXT_LENGTH_KEY_ORIGINAL_ERROR_CODE,
    CONTEXT_LENGTH_KEY_UPSTREAM_CONTEXT_WINDOW_TOKENS,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import ContextLengthExceededException
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.context_length_policy import (
    UpstreamContextLengthPolicy,
    match_context_length_exception,
    match_context_length_payload,
    stated_context_window_of_exception,
    stated_context_window_of_payload,
)

logger = get_logger("model_hub.context_length")

# Failures that are never an overflow whatever their text says: the gateway
# already decided what they are (timeouts may have billed; quota is per key).
_NEVER_OVERFLOW_CODES: frozenset[str] = frozenset(
    {
        ErrorCodeEnum.PROVIDER_TIMEOUT.value,
        ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED.value,
    }
)
_ERROR_KEY = "error"
_TYPE_KEY = "type"
_CODE_KEY = "code"
_RETRYABLE_KEY = "retryable"
_STATUS_CODE_KEY = "status_code"
_STREAM_EVENT_TYPE_ERROR = "error"
# Cheap pre-filter: only frames mentioning "error" are decoded.
_ERROR_EVENT_MARKER = '"error"'


def estimated_context_tokens(pricing_context: object | None) -> int | None:
    """Request-side context estimate computed by the pricing policy, if any."""
    policy = getattr(pricing_context, "policy", None)
    estimated = getattr(policy, "estimated_context_tokens", None)
    if isinstance(estimated, int) and not isinstance(estimated, bool) and estimated > 0:
        return estimated
    return None


def context_length_exceeded_exception(
    exc: BaseException,
    *,
    model_id: str | None,
    context_window_tokens: int | None,
    estimated_tokens: int | None,
    provider: str | None = None,
    trace_id: str | None = None,
    request_id: str | None = None,
    policy: UpstreamContextLengthPolicy | None = None,
) -> ContextLengthExceededException | None:
    """The overflow form of a provider failure, or ``None`` when it is not one.

    :param exc: failure raised by an adapter (any exception type).
    :param model_id: requested model id (diagnostic ``model``).
    :param context_window_tokens: the model's configured window, if known.
    :param estimated_tokens: gateway estimate of the request's context tokens.
    :param provider: provider label for the log line.
    :param trace_id: trace id for the log line.
    :param request_id: request id for the log line.
    :param policy: rule vocabulary; ``None`` uses the settings-backed policy.
    """
    # Already decided (possibly re-wrapped by a failover loop on the way out).
    for decided in (exc, exc.__cause__):
        if isinstance(decided, ContextLengthExceededException):
            return decided
    if str(getattr(exc, "code", "")) in _NEVER_OVERFLOW_CODES:
        return None
    match = match_context_length_exception(exc, policy=policy)
    if match is None:
        return None
    raw_payload = getattr(exc, "upstream_error", None)
    upstream_error: dict[str, Any] = dict(raw_payload) if isinstance(raw_payload, dict) else {}
    stated = stated_context_window_of_exception(exc)
    configured = _positive(context_window_tokens)
    diagnostics: dict[str, Any] = {
        CONTEXT_LENGTH_KEY_ORIGINAL_ERROR_CODE: match.original_error_code,
        CONTEXT_LENGTH_KEY_CONTEXT_WINDOW_TOKENS: configured if configured is not None else stated,
        CONTEXT_LENGTH_KEY_UPSTREAM_CONTEXT_WINDOW_TOKENS: stated,
        CONTEXT_LENGTH_KEY_ESTIMATED_TOKENS: _positive(estimated_tokens),
        CONTEXT_LENGTH_KEY_MODEL: model_id or None,
    }
    for key, value in diagnostics.items():
        if value is not None:
            upstream_error[key] = value
    message = getattr(exc, "message", None)
    overflow = ContextLengthExceededException(
        message if isinstance(message, str) and message else str(exc),
        upstream_error=upstream_error or None,
        usage=getattr(exc, "usage", None),
    )
    overflow.__cause__ = exc
    logger.warning(
        "upstream context length exceeded, not failing over provider=%s model=%s "
        "rule=%s original_error_code=%s upstream_status=%s from_code=%s "
        "context_window_tokens=%s upstream_context_window_tokens=%s estimated_tokens=%s "
        "trace_id=%s request_id=%s",
        provider,
        model_id,
        match.rule.value,
        match.original_error_code,
        getattr(exc, "status_code", None),
        getattr(exc, "code", type(exc).__name__),
        context_window_tokens,
        stated,
        estimated_tokens,
        trace_id,
        request_id,
    )
    return overflow


def rewrite_context_length_error_event(
    payload_json: str,
    *,
    policy: UpstreamContextLengthPolicy | None = None,
) -> str:
    """Add the gateway verdict to a forwarded upstream SSE ``error`` event.

    Only an ``{"type": "error", "error": {...}}`` event that the rules
    recognise is changed: ``error.code`` becomes ``CONTEXT_LENGTH_EXCEEDED``
    (a different upstream ``code`` moves to ``original_error_code``),
    ``retryable`` false and ``status_code`` 400; a window the upstream stated
    is added as ``upstream_context_window_tokens`` and, when the event has
    none, ``context_window_tokens``. Every other frame is returned as is.
    """
    if _ERROR_EVENT_MARKER not in payload_json:
        return payload_json
    try:
        event = json.loads(payload_json)
    except (json.JSONDecodeError, TypeError):
        return payload_json
    if not isinstance(event, dict) or event.get(_TYPE_KEY) != _STREAM_EVENT_TYPE_ERROR:
        return payload_json
    error = event.get(_ERROR_KEY)
    if not isinstance(error, dict):
        return payload_json
    code = error.get(_CODE_KEY)
    if code == ErrorCodeEnum.CONTEXT_LENGTH_EXCEEDED.value:
        return payload_json
    if match_context_length_payload(event, policy=policy) is None:
        return payload_json
    rewritten = dict(error)
    if code not in (None, "") and CONTEXT_LENGTH_KEY_ORIGINAL_ERROR_CODE not in rewritten:
        rewritten[CONTEXT_LENGTH_KEY_ORIGINAL_ERROR_CODE] = code
    rewritten[_CODE_KEY] = ErrorCodeEnum.CONTEXT_LENGTH_EXCEEDED.value
    rewritten[_RETRYABLE_KEY] = False
    rewritten[_STATUS_CODE_KEY] = CONTEXT_LENGTH_EXCEEDED_HTTP_STATUS
    stated = stated_context_window_of_payload(event)
    if stated is not None:
        rewritten[CONTEXT_LENGTH_KEY_UPSTREAM_CONTEXT_WINDOW_TOKENS] = stated
        rewritten.setdefault(CONTEXT_LENGTH_KEY_CONTEXT_WINDOW_TOKENS, stated)
    return json.dumps({**event, _ERROR_KEY: rewritten}, ensure_ascii=False)


def _positive(value: int | None) -> int | None:
    """``value`` when it is a positive int, else ``None``."""
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value
    return None


__all__ = [
    "context_length_exceeded_exception",
    "estimated_context_tokens",
    "rewrite_context_length_error_event",
]
