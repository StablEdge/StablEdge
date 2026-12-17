"""Upstream "input exceeds the context window" detection (provider-agnostic).

Before 0.4.7 an oversized request came back as whatever the adapter's status
table said: ``VALIDATION_ERROR``, ``PROVIDER_RESPONSE_INCOMPLETE`` or even the
retryable ``PROVIDER_CALL_FAILED`` (every key was then tried with the same
payload). Callers could not tell "compact the conversation" from other 400s.

This module only *recognises* the condition from generic data -- HTTP status,
``error.type`` / ``error.code`` and message keywords -- configured through the
``UPSTREAM_CONTEXT_LENGTH_*`` settings. It never names a vendor and has no
per-model rule. The application layer applies it to every provider failure
before key failover (``app/application/services/context_length_failover.py``)
and turns a hit into ``ContextLengthExceededException``.

Rules:

* the upstream status is ``400`` / ``422`` or unknown (in-stream errors);
  401 / 403 / 413 / 429 / 5xx never match;
* then any one of: ``error.type`` or ``error.code`` (case-insensitive) listed
  in ``UPSTREAM_CONTEXT_LENGTH_ERROR_TYPES``, or a message containing one of
  ``UPSTREAM_CONTEXT_LENGTH_MESSAGE_KEYWORDS`` (``a&b`` needs every term).
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from enum import Enum
from functools import lru_cache
from typing import TYPE_CHECKING, Any

from stabledge_mh.config.constants import (
    CONTEXT_LENGTH_ORIGINAL_ERROR_CODE_PATTERN,
    UPSTREAM_CONTEXT_LENGTH_DEFAULT_ERROR_TYPES,
    UPSTREAM_CONTEXT_LENGTH_DEFAULT_MESSAGE_KEYWORDS,
    UPSTREAM_CONTEXT_LENGTH_HTTP_STATUSES,
    UPSTREAM_CONTEXT_WINDOW_ERROR_KEYS,
    UPSTREAM_CONTEXT_WINDOW_MESSAGE_PATTERNS,
    UPSTREAM_CONTEXT_WINDOW_RANGE,
    UPSTREAM_QUOTA_KEYWORD_ALL_OF_SEPARATOR,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.upstream_quota_policy import (
    UpstreamErrorFields,
    extract_upstream_error_fields,
)

if TYPE_CHECKING:
    from stabledge_mh.config.settings import Settings

logger = get_logger("model_hub.providers.context_length_policy")

# Flat diagnostic shape some adapters attach (``{error_type, error_message,
# body}``); ``body`` holds the upstream body as an object or raw text.
_FLAT_TYPE_KEY = "error_type"
_FLAT_MESSAGE_KEY = "error_message"
_BODY_KEY = "body"
_STATUS_ATTR = "status_code"
_UPSTREAM_STATUS_ATTR = "upstream_status_code"
_MESSAGE_ATTR = "message"
_UPSTREAM_ERROR_ATTR = "upstream_error"
_ORIGINAL_ERROR_CODE_RE = re.compile(CONTEXT_LENGTH_ORIGINAL_ERROR_CODE_PATTERN)
_WINDOW_PATTERNS: tuple[re.Pattern[str], ...] = tuple(
    re.compile(pattern, re.IGNORECASE) for pattern in UPSTREAM_CONTEXT_WINDOW_MESSAGE_PATTERNS
)
_ERROR_OBJECT_KEY = "error"


class ContextLengthRule(str, Enum):
    """Which rule group recognised the overflow (log field only)."""

    ERROR_TYPE = "error_type"
    ERROR_CODE = "error_code"
    MESSAGE_KEYWORD = "message_keyword"


@dataclass(frozen=True, slots=True)
class UpstreamContextLengthPolicy:
    """Configured vocabulary of the context-length rules (all lower-case).

    :ivar error_types: ``error.type`` / ``error.code`` values meaning overflow.
    :ivar message_keyword_groups: each group matches when every term occurs in
        the lower-cased message.
    """

    error_types: frozenset[str]
    message_keyword_groups: tuple[tuple[str, ...], ...]

    @classmethod
    def build(
        cls,
        *,
        error_types: Iterable[str],
        message_keywords: Iterable[str],
    ) -> UpstreamContextLengthPolicy:
        """Normalise raw config lists (``a&b`` keyword entries become groups)."""
        normalised_types = frozenset(
            item.strip().lower() for item in error_types if item and item.strip()
        )
        groups: list[tuple[str, ...]] = []
        for entry in message_keywords:
            if not entry:
                continue
            terms = tuple(
                term.strip().lower()
                for term in entry.split(UPSTREAM_QUOTA_KEYWORD_ALL_OF_SEPARATOR)
                if term.strip()
            )
            if terms and terms not in groups:
                groups.append(terms)
        return cls(error_types=normalised_types, message_keyword_groups=tuple(groups))

    @classmethod
    def defaults(cls) -> UpstreamContextLengthPolicy:
        """Policy built from the in-code defaults (no settings access)."""
        return cls.build(
            error_types=UPSTREAM_CONTEXT_LENGTH_DEFAULT_ERROR_TYPES,
            message_keywords=UPSTREAM_CONTEXT_LENGTH_DEFAULT_MESSAGE_KEYWORDS,
        )

    @classmethod
    def from_settings(cls, settings: Settings) -> UpstreamContextLengthPolicy:
        """Policy built from ``UPSTREAM_CONTEXT_LENGTH_*`` settings."""
        return cls.build(
            error_types=settings.upstream_context_length_error_types,
            message_keywords=settings.upstream_context_length_message_keywords,
        )


@dataclass(frozen=True, slots=True)
class ContextLengthMatch:
    """A recognised overflow.

    :ivar rule: rule group that matched.
    :ivar original_error_code: upstream ``error.code`` (else ``error.type``)
        when it fits ``CONTEXT_LENGTH_ORIGINAL_ERROR_CODE_PATTERN``; ``None``
        when the upstream gave none.
    """

    rule: ContextLengthRule
    original_error_code: str | None


@lru_cache(maxsize=1)
def get_context_length_policy() -> UpstreamContextLengthPolicy:
    """Process-wide policy from settings (cached; tests pass ``policy=`` instead).

    Falls back to the in-code defaults when settings cannot be loaded, so error
    classification never raises because of configuration.
    """
    try:
        from stabledge_mh.config.settings import get_settings

        return UpstreamContextLengthPolicy.from_settings(get_settings())
    except Exception as exc:  # noqa: BLE001 - classification must not crash
        logger.warning(
            "context length policy falls back to defaults err_type=%s err=%s",
            type(exc).__name__,
            exc,
        )
        return UpstreamContextLengthPolicy.defaults()


def reset_context_length_policy_cache() -> None:
    """Drop the cached policy (tests that change ``UPSTREAM_CONTEXT_LENGTH_*`` env)."""
    get_context_length_policy.cache_clear()


def status_qualifies(status_code: int | None) -> bool:
    """Whether an upstream status may carry a context overflow (unknown = yes)."""
    return status_code is None or status_code in UPSTREAM_CONTEXT_LENGTH_HTTP_STATUSES


def match_context_length_fields(
    fields: Iterable[UpstreamErrorFields],
    texts: Iterable[str] = (),
    *,
    status_code: int | None = None,
    policy: UpstreamContextLengthPolicy | None = None,
) -> ContextLengthMatch | None:
    """Match the rules over extracted error fields plus free-text messages.

    :param fields: ``type`` / ``code`` / ``message`` sets pulled out of the
        upstream payload(s).
    :param texts: further messages (exception text) checked for keywords only.
    :param status_code: upstream HTTP status, ``None`` when unknown.
    :param policy: rule vocabulary; ``None`` uses :func:`get_context_length_policy`.
    """
    if not status_qualifies(status_code):
        return None
    active = policy if policy is not None else get_context_length_policy()
    field_list = list(fields)
    original = _original_error_code(field_list)
    for item in field_list:
        if item.error_type and item.error_type.strip().lower() in active.error_types:
            return ContextLengthMatch(ContextLengthRule.ERROR_TYPE, original)
        if item.error_code and item.error_code.strip().lower() in active.error_types:
            return ContextLengthMatch(ContextLengthRule.ERROR_CODE, original)
    messages = [item.message for item in field_list if item.message]
    messages.extend(text for text in texts if text)
    for message in messages:
        lowered = message.lower()
        for group in active.message_keyword_groups:
            if all(term in lowered for term in group):
                return ContextLengthMatch(ContextLengthRule.MESSAGE_KEYWORD, original)
    return None


def match_context_length_payload(
    payload: dict[str, Any] | None,
    *,
    status_code: int | None = None,
    policy: UpstreamContextLengthPolicy | None = None,
) -> ContextLengthMatch | None:
    """Rules over one upstream error payload (HTTP body or SSE error event)."""
    fields = list(_payload_fields(payload, status_code=status_code))
    resolved_status = status_code
    if resolved_status is None and fields:
        resolved_status = fields[0].status_code
    return match_context_length_fields(fields, status_code=resolved_status, policy=policy)


def match_context_length_exception(
    exc: BaseException,
    *,
    policy: UpstreamContextLengthPolicy | None = None,
) -> ContextLengthMatch | None:
    """Rules over a provider failure: its status, ``upstream_error`` and text.

    Looks one ``__cause__`` deep, because adapters often wrap the SDK error.
    """
    status_code = _status_of(exc)
    payload = getattr(exc, _UPSTREAM_ERROR_ATTR, None)
    fields = list(_payload_fields(payload if isinstance(payload, dict) else None))
    if status_code is None and fields:
        status_code = fields[0].status_code
    return match_context_length_fields(
        fields,
        _exception_texts(exc),
        status_code=status_code,
        policy=policy,
    )


def stated_context_window_of_payload(payload: dict[str, Any] | None) -> int | None:
    """Window the upstream stated in one error payload (HTTP body or SSE event).

    Call only for a recognised overflow; ``None`` when nothing states it.
    """
    fields = list(_payload_fields(payload))
    return _stated_window(_window_objects(payload), [f.message for f in fields if f.message])


def stated_context_window_of_exception(exc: BaseException) -> int | None:
    """Window the upstream stated in a provider failure (payload, then exception text).

    Call only for a recognised overflow; ``None`` when nothing states it.
    """
    payload = getattr(exc, _UPSTREAM_ERROR_ATTR, None)
    payload = payload if isinstance(payload, dict) else None
    texts = [f.message for f in _payload_fields(payload) if f.message]
    texts.extend(_exception_texts(exc))
    return _stated_window(_window_objects(payload), texts)


def failure_status(exc: BaseException) -> int | None:
    """Upstream HTTP status of a provider failure (one ``__cause__`` deep), if known."""
    return _status_of(exc)


def failure_texts(exc: BaseException) -> list[str]:
    """Every message a provider failure carries: payload fields, then exception text."""
    payload = getattr(exc, _UPSTREAM_ERROR_ATTR, None)
    payload = payload if isinstance(payload, dict) else None
    texts = [f.message for f in _payload_fields(payload) if f.message]
    texts.extend(text for text in _exception_texts(exc) if text not in texts)
    return texts


def _window_objects(payload: dict[str, Any] | None) -> list[dict[str, Any]]:
    """The payload, its ``error`` object and the same two of a JSON ``body``."""
    if not isinstance(payload, dict):
        return []
    objects: list[dict[str, Any]] = [payload]
    body = payload.get(_BODY_KEY)
    if isinstance(body, str) and body.strip():
        try:
            body = json.loads(body)
        except (json.JSONDecodeError, TypeError):
            body = None
    if isinstance(body, dict):
        objects.append(body)
    for item in list(objects):
        inner = item.get(_ERROR_OBJECT_KEY)
        if isinstance(inner, dict):
            objects.append(inner)
    return objects


def _window_value(value: Any) -> int | None:
    """``value`` as a window when it is an int (or digits with commas) inside the range."""
    if isinstance(value, str):
        digits = value.replace(",", "")
        value = int(digits) if digits.isdecimal() else None
    if not isinstance(value, int) or isinstance(value, bool):
        return None
    low, high = UPSTREAM_CONTEXT_WINDOW_RANGE
    return value if low <= value <= high else None


def _stated_window(objects: list[dict[str, Any]], texts: list[str]) -> int | None:
    """First window found: structured keys first, then message patterns."""
    for item in objects:
        for key in UPSTREAM_CONTEXT_WINDOW_ERROR_KEYS:
            window = _window_value(item.get(key))
            if window is not None:
                return window
    for text in texts:
        for pattern in _WINDOW_PATTERNS:
            found = pattern.search(text)
            window = _window_value(found.group(1)) if found else None
            if window is not None:
                return window
    return None


def _status_of(exc: BaseException) -> int | None:
    """Upstream HTTP status of the failure or of the error it wraps.

    ``upstream_status_code`` (set when the gateway status differs from the
    upstream one) wins over ``status_code``.
    """
    for candidate in (exc, exc.__cause__):
        if candidate is None:
            continue
        for attr in (_UPSTREAM_STATUS_ATTR, _STATUS_ATTR):
            value = getattr(candidate, attr, None)
            if isinstance(value, int) and not isinstance(value, bool):
                return value
    return None


def _payload_fields(
    payload: dict[str, Any] | None,
    *,
    status_code: int | None = None,
) -> Iterator[UpstreamErrorFields]:
    """Every error-field set a payload carries (nested, ``body`` and flat forms).

    The upstream body comes before the flat adapter keys so that
    ``original_error_code`` prefers the upstream's own type over an SDK
    exception class name.
    """
    if not isinstance(payload, dict):
        return
    yield extract_upstream_error_fields(payload, status_code=status_code)
    body = payload.get(_BODY_KEY)
    if isinstance(body, str) and body.strip():
        try:
            body = json.loads(body)
        except (json.JSONDecodeError, TypeError):
            yield UpstreamErrorFields(status_code, None, None, body)
    if isinstance(body, dict):
        yield extract_upstream_error_fields(body, status_code=status_code)
    flat_type = payload.get(_FLAT_TYPE_KEY)
    flat_message = payload.get(_FLAT_MESSAGE_KEY)
    if isinstance(flat_type, str) or isinstance(flat_message, str):
        yield UpstreamErrorFields(
            status_code,
            flat_type if isinstance(flat_type, str) and flat_type.strip() else None,
            None,
            flat_message if isinstance(flat_message, str) and flat_message.strip() else None,
        )


def _exception_texts(exc: BaseException) -> list[str]:
    """Message texts of the failure and of the error it wraps (deduplicated)."""
    texts: list[str] = []
    for candidate in (exc, exc.__cause__):
        if candidate is None:
            continue
        message = getattr(candidate, _MESSAGE_ATTR, None)
        for text in (message if isinstance(message, str) else None, str(candidate)):
            if text and text not in texts:
                texts.append(text)
    return texts


def _original_error_code(fields: list[UpstreamErrorFields]) -> str | None:
    """Upstream ``error.code`` (else ``error.type``) in the agreed shape, if any."""
    for attr in ("error_code", "error_type"):
        for item in fields:
            value = getattr(item, attr)
            if isinstance(value, str):
                text = value.strip()
                if _ORIGINAL_ERROR_CODE_RE.match(text):
                    return text
    return None


__all__ = [
    "ContextLengthMatch",
    "ContextLengthRule",
    "UpstreamContextLengthPolicy",
    "failure_status",
    "failure_texts",
    "get_context_length_policy",
    "match_context_length_exception",
    "match_context_length_fields",
    "match_context_length_payload",
    "reset_context_length_policy_cache",
    "stated_context_window_of_exception",
    "stated_context_window_of_payload",
    "status_qualifies",
]
