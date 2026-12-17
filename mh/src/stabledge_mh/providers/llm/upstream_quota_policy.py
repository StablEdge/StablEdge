"""Upstream "quota / balance exhausted" detection (provider-agnostic).

2026-11-26 incident: an upstream answered HTTP 402 with
``{"error": {"type": "permission_error", "message": "The free trial quota ...
has been exhausted ... postpaid billing is not enabled ..."}}``. The wire's
``error.type`` table won over the status code, so the failure became a
retryable ``PROVIDER_AUTH_FAILED`` and callers were told "auth failed, retry".

This module only *recognises* the condition from generic data -- HTTP status,
``error.type`` / ``error.code`` and message keywords -- configured through the
``UPSTREAM_QUOTA_*`` settings. It never names a vendor and has no per-model
rule. Every LLM ``error_mapping`` calls it **first** (HTTP and SSE / in-stream
errors) and maps a hit to ``ErrorCodeEnum.PROVIDER_QUOTA_EXHAUSTED`` with
``retryable=True`` so credential failover moves on to the next key; the
application layer turns the exhausted-candidates exit into HTTP 503 /
``retryable=false`` (see ``app/application/services/upstream_quota_failover.py``).

Rules (any one is enough):

* HTTP status ``402`` -- regardless of the body type (``402 +
  permission_error`` is exhausted, not an auth failure);
* ``error.type`` or ``error.code`` (case-insensitive) listed in
  ``UPSTREAM_QUOTA_ERROR_TYPES``;
* the message contains one of ``UPSTREAM_QUOTA_MESSAGE_KEYWORDS``
  (case-insensitive); an entry ``a&b`` needs every term.

HTTP 429 alone is a rate limit and never matches; only an explicit type /
code / message hit turns a 429 into an exhausted quota.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from enum import Enum
from functools import lru_cache
from typing import TYPE_CHECKING, Any

from stabledge_mh.config.constants import (
    UPSTREAM_QUOTA_DEFAULT_ERROR_TYPES,
    UPSTREAM_QUOTA_DEFAULT_MESSAGE_KEYWORDS,
    UPSTREAM_QUOTA_HTTP_STATUS,
    UPSTREAM_QUOTA_KEYWORD_ALL_OF_SEPARATOR,
)
from stabledge_mh.infra.logging.logger import get_logger

if TYPE_CHECKING:
    from stabledge_mh.config.settings import Settings

logger = get_logger("model_hub.providers.upstream_quota_policy")

_ERROR_KEY = "error"
_RESPONSE_KEY = "response"
_TYPE_KEY = "type"
_CODE_KEY = "code"
_MESSAGE_KEY = "message"
_RAW_TEXT_KEY = "raw_text"
# In-stream error payloads sometimes carry the HTTP status inline; the first
# key that parses as a positive integer wins (same order as the wires use).
_INLINE_STATUS_KEYS: tuple[str, ...] = ("status_code", "http_status", "status")


class QuotaRule(str, Enum):
    """Which rule group recognised the exhausted quota (log field only)."""

    HTTP_STATUS = "http_status"
    ERROR_TYPE = "error_type"
    ERROR_CODE = "error_code"
    MESSAGE_KEYWORD = "message_keyword"


@dataclass(frozen=True, slots=True)
class UpstreamQuotaPolicy:
    """Configured vocabulary of the quota rules (all entries lower-case).

    :ivar error_types: ``error.type`` / ``error.code`` values meaning exhausted.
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
    ) -> UpstreamQuotaPolicy:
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
    def defaults(cls) -> UpstreamQuotaPolicy:
        """Policy built from the in-code defaults (no settings access)."""
        return cls.build(
            error_types=UPSTREAM_QUOTA_DEFAULT_ERROR_TYPES,
            message_keywords=UPSTREAM_QUOTA_DEFAULT_MESSAGE_KEYWORDS,
        )

    @classmethod
    def from_settings(cls, settings: Settings) -> UpstreamQuotaPolicy:
        """Policy built from ``UPSTREAM_QUOTA_ERROR_TYPES`` / ``..._MESSAGE_KEYWORDS``."""
        return cls.build(
            error_types=settings.upstream_quota_error_types,
            message_keywords=settings.upstream_quota_message_keywords,
        )


@dataclass(frozen=True, slots=True)
class UpstreamErrorFields:
    """Generic fields pulled out of one upstream error payload."""

    status_code: int | None
    error_type: str | None
    error_code: str | None
    message: str | None


@lru_cache(maxsize=1)
def get_upstream_quota_policy() -> UpstreamQuotaPolicy:
    """Process-wide policy from settings (cached; tests pass ``policy=`` instead).

    Falls back to the in-code defaults when settings cannot be loaded, so error
    classification never raises because of configuration.
    """
    try:
        from stabledge_mh.config.settings import get_settings

        return UpstreamQuotaPolicy.from_settings(get_settings())
    except Exception as exc:  # noqa: BLE001 - classification must not crash
        logger.warning(
            "upstream quota policy falls back to defaults err_type=%s err=%s",
            type(exc).__name__,
            exc,
        )
        return UpstreamQuotaPolicy.defaults()


def reset_upstream_quota_policy_cache() -> None:
    """Drop the cached policy (tests that change ``UPSTREAM_QUOTA_*`` env)."""
    get_upstream_quota_policy.cache_clear()


def match_quota_rule(
    status_code: int | None,
    error_type: str | None,
    error_code: str | None,
    message: str | None,
    *,
    policy: UpstreamQuotaPolicy | None = None,
) -> QuotaRule | None:
    """Return the first rule group that says "quota exhausted", else ``None``.

    :param status_code: upstream HTTP status (``None`` for in-stream errors).
    :param error_type: upstream ``error.type``.
    :param error_code: upstream ``error.code`` (numbers already stringified).
    :param message: upstream error message.
    :param policy: rule vocabulary; ``None`` uses :func:`get_upstream_quota_policy`.
    """
    if status_code == UPSTREAM_QUOTA_HTTP_STATUS:
        return QuotaRule.HTTP_STATUS
    active = policy if policy is not None else get_upstream_quota_policy()
    if error_type and error_type.strip().lower() in active.error_types:
        return QuotaRule.ERROR_TYPE
    if error_code and error_code.strip().lower() in active.error_types:
        return QuotaRule.ERROR_CODE
    if message:
        lowered = message.lower()
        for group in active.message_keyword_groups:
            if all(term in lowered for term in group):
                return QuotaRule.MESSAGE_KEYWORD
    return None


def is_quota_exhausted(
    status_code: int | None,
    error_type: str | None,
    error_code: str | None,
    message: str | None,
    *,
    policy: UpstreamQuotaPolicy | None = None,
) -> bool:
    """Whether the upstream error means the credential's quota / balance is spent."""
    return match_quota_rule(status_code, error_type, error_code, message, policy=policy) is not None


def extract_upstream_error_fields(
    payload: dict[str, Any] | None,
    *,
    status_code: int | None = None,
) -> UpstreamErrorFields:
    """Pull ``type`` / ``code`` / ``message`` / inline status out of an error payload.

    Understands the common envelopes: ``{"error": {...}}``,
    ``{"response": {"error": {...}}}``, ``{"error": "text"}``, a bare inner
    object and the ``{"raw_text": ...}`` form produced for non-JSON bodies.

    :param payload: parsed HTTP error body or SSE error event data.
    :param status_code: HTTP status when known; otherwise an inline status
        field of the payload is used.
    """
    if not isinstance(payload, dict):
        return UpstreamErrorFields(status_code, None, None, None)
    inner = _inner_error(payload)
    error_type = _text(inner.get(_TYPE_KEY))
    error_code = _text(inner.get(_CODE_KEY))
    message = _text(inner.get(_MESSAGE_KEY))
    if inner is not payload:
        if error_code is None:
            error_code = _text(payload.get(_CODE_KEY))
        if message is None:
            message = _text(payload.get(_MESSAGE_KEY))
    raw_error = payload.get(_ERROR_KEY)
    if message is None and isinstance(raw_error, str) and raw_error.strip():
        message = raw_error
    if message is None:
        message = _text(payload.get(_RAW_TEXT_KEY))
    resolved_status = status_code if status_code is not None else _inline_status(inner)
    return UpstreamErrorFields(resolved_status, error_type, error_code, message)


def match_quota_rule_for_payload(
    payload: dict[str, Any] | None,
    *,
    status_code: int | None = None,
    policy: UpstreamQuotaPolicy | None = None,
) -> QuotaRule | None:
    """:func:`match_quota_rule` over :func:`extract_upstream_error_fields`."""
    fields = extract_upstream_error_fields(payload, status_code=status_code)
    return match_quota_rule(
        fields.status_code,
        fields.error_type,
        fields.error_code,
        fields.message,
        policy=policy,
    )


def is_quota_exhausted_payload(
    payload: dict[str, Any] | None,
    *,
    status_code: int | None = None,
    policy: UpstreamQuotaPolicy | None = None,
) -> bool:
    """Shared entry point of every LLM ``error_mapping`` (HTTP and SSE errors).

    :param payload: parsed error body / SSE error data (``None`` allowed).
    :param status_code: HTTP status for HTTP errors; ``None`` for in-stream
        errors (an inline ``status_code`` / ``http_status`` / ``status`` field
        is honoured then).
    :param policy: rule vocabulary; ``None`` uses the settings-backed policy.
    """
    return match_quota_rule_for_payload(payload, status_code=status_code, policy=policy) is not None


def _inner_error(payload: dict[str, Any]) -> dict[str, Any]:
    """Innermost error object of a payload (the payload itself when flat)."""
    error = payload.get(_ERROR_KEY)
    if isinstance(error, dict):
        return error
    response = payload.get(_RESPONSE_KEY)
    if isinstance(response, dict) and isinstance(response.get(_ERROR_KEY), dict):
        return response[_ERROR_KEY]
    return payload


def _text(value: Any) -> str | None:
    """Non-empty string form of a scalar field (numbers stringified, bools ignored)."""
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        return value if value.strip() else None
    if isinstance(value, int):
        return str(value)
    return None


def _inline_status(inner: dict[str, Any]) -> int | None:
    """First inline status field that parses as a positive integer."""
    for key in _INLINE_STATUS_KEYS:
        value = inner.get(key)
        if isinstance(value, bool):
            continue
        if isinstance(value, int) and value > 0:
            return value
        if isinstance(value, str) and value.strip().isdigit():
            number = int(value.strip())
            if number > 0:
                return number
    return None


__all__ = [
    "QuotaRule",
    "UpstreamErrorFields",
    "UpstreamQuotaPolicy",
    "extract_upstream_error_fields",
    "get_upstream_quota_policy",
    "is_quota_exhausted",
    "is_quota_exhausted_payload",
    "match_quota_rule",
    "match_quota_rule_for_payload",
    "reset_upstream_quota_policy_cache",
]
