"""Generic "the answer ended on the output-length limit" detection (alignment doc A3).

An upstream 2xx answer with no text and no tool calls is normally an incomplete
response (``PROVIDER_RESPONSE_INCOMPLETE``). When the upstream says it stopped
because the output-length limit was reached (typically the whole budget went into
thinking), the call did complete as requested: it is returned as a normal 200 result,
billed as a success, and the caller sees the length-limit stop in its own protocol:

* ``/v1/chat/completions``: ``finish_reason="length"``;
* ``/v1/messages``: ``stop_reason="max_tokens"``;
* ``/v1/responses``: ``status="incomplete"`` + ``incomplete_details.reason="max_output_tokens"``.

The decision reads only the stop value the upstream reports, through one table of
known length-limit spellings; it never branches on provider or model names.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

# Every stop / finish / incomplete reason spelling that means "stopped at the
# output-length limit". Compared case-insensitively.
LENGTH_LIMIT_STOP_REASONS: frozenset[str] = frozenset(
    {
        "length",  # OpenAI Chat Completions finish_reason
        "max_tokens",  # Anthropic Messages stop_reason (Gemini MAX_TOKENS via lower())
        "max_output_tokens",  # OpenAI Responses incomplete_details.reason
        "model_context_window_exceeded",  # generation reached the context window
    }
)

CHAT_FINISH_REASON_LENGTH = "length"
MESSAGES_STOP_REASON_MAX_TOKENS = "max_tokens"
MESSAGES_STOP_REASON_REFUSAL = "refusal"
RESPONSES_STATUS_INCOMPLETE = "incomplete"
RESPONSES_INCOMPLETE_REASON_MAX_OUTPUT_TOKENS = "max_output_tokens"
RESPONSES_INCOMPLETE_REASON_CONTENT_FILTER = "content_filter"

# ``message_delta`` frames are the only Messages stream frames carrying a stop reason.
_MESSAGE_DELTA_TYPE = "message_delta"
_STOP_REASON_KEY = "stop_reason"


def to_chat_finish_reason(reason: str) -> str:
    """Return the Chat Completions spelling of an upstream finish / stop reason.

    A length-limit spelling becomes ``"length"``; anything else passes through.

    :param reason: finish / stop reason carried on the gateway result.
    :return: the value written to ``finish_reason`` of ``/v1/chat/completions``.
    """
    return CHAT_FINISH_REASON_LENGTH if is_length_limit_stop(reason) else reason


def to_messages_stop_reason(reason: str | None) -> str | None:
    """Return the Messages spelling of an upstream stop / finish reason.

    Every length-limit spelling (any case) becomes ``"max_tokens"`` so callers see
    one truncation value; anything else, including ``None``, passes through.

    :param reason: stop reason carried on the gateway result or stream frame.
    :return: the value written to ``stop_reason`` of ``/v1/messages``.
    """
    return MESSAGES_STOP_REASON_MAX_TOKENS if is_length_limit_stop(reason) else reason


def responses_messages_stop_reason(payload: object) -> str:
    """Messages ``stop_reason`` of a Responses payload that ended ``incomplete``.

    A content-filter stop is a refusal, not a truncation; any other incomplete
    reason (or none) means generation stopped at a limit.

    :param payload: raw Responses body or the ``response`` object of a terminal event.
    :return: ``"refusal"`` or ``"max_tokens"``.
    """
    reason = (responses_incomplete_reason(payload) or "").strip().lower()
    if reason == RESPONSES_INCOMPLETE_REASON_CONTENT_FILTER:
        return MESSAGES_STOP_REASON_REFUSAL
    return MESSAGES_STOP_REASON_MAX_TOKENS


def normalize_messages_stop_frame(payload_json: str) -> str:
    """Rewrite a Messages ``message_delta`` frame so its stop reason is canonical.

    Frames without a length-limit spelling other than ``max_tokens`` are returned
    unchanged (same string), so the common path costs one substring check.

    :param payload_json: one SSE ``data`` payload (JSON text).
    :return: the payload, with ``delta.stop_reason`` normalized when needed.
    """
    if _STOP_REASON_KEY not in payload_json:
        return payload_json
    try:
        frame = json.loads(payload_json)
    except (json.JSONDecodeError, TypeError):
        return payload_json
    if not isinstance(frame, dict) or frame.get("type") != _MESSAGE_DELTA_TYPE:
        return payload_json
    delta = frame.get("delta")
    if not isinstance(delta, dict):
        return payload_json
    reason = delta.get(_STOP_REASON_KEY)
    normalized = to_messages_stop_reason(reason) if isinstance(reason, str) else reason
    if normalized == reason:
        return payload_json
    delta[_STOP_REASON_KEY] = normalized
    return json.dumps(frame, ensure_ascii=False)


def is_length_limit_stop(reason: object) -> bool:
    """Return whether an upstream stop / finish reason means "output-length limit".

    :param reason: raw ``finish_reason`` / ``stop_reason`` / incomplete reason.
    :return: ``True`` only for a string listed in :data:`LENGTH_LIMIT_STOP_REASONS`.
    """
    return isinstance(reason, str) and reason.strip().lower() in LENGTH_LIMIT_STOP_REASONS


def responses_incomplete_reason(payload: object) -> str | None:
    """Return the canonical ``incomplete_details.reason`` of a Responses payload.

    A length-limit spelling is normalized to ``max_output_tokens`` so ``/v1/responses``
    always shows the OpenAI value; other reasons pass through unchanged.

    :param payload: raw Responses JSON body (or ``response`` object of a terminal event).
    :return: the reason, or ``None`` when the payload carries none.
    """
    if not isinstance(payload, Mapping):
        return None
    details = payload.get("incomplete_details")
    if not isinstance(details, Mapping):
        return None
    reason = details.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        return None
    if is_length_limit_stop(reason):
        return RESPONSES_INCOMPLETE_REASON_MAX_OUTPUT_TOKENS
    return reason


def responses_hit_length_limit(payload: Mapping[str, Any] | None) -> bool:
    """Return whether a Responses payload ended incomplete on the output-length limit.

    :param payload: raw Responses JSON body.
    :return: ``True`` for ``status=incomplete`` with a length-limit incomplete reason.
    """
    if not isinstance(payload, Mapping):
        return False
    status = payload.get("status")
    if not isinstance(status, str) or status.strip().lower() != RESPONSES_STATUS_INCOMPLETE:
        return False
    return responses_incomplete_reason(payload) == RESPONSES_INCOMPLETE_REASON_MAX_OUTPUT_TOKENS
