"""Keep the upstream ``Retry-After`` hint on ``ProviderException.upstream_error``.

Provider-agnostic: every ``build_upstream_error_payload`` calls
:func:`attach_retry_after` with the HTTP response headers it already has.
The value is stored as whole seconds under :data:`UPSTREAM_ERROR_RETRY_AFTER_KEY`
so an edge that wants to relay it (the Me core's 429 answers, §11 Q6) does
not need the provider's raw response. Header formats (RFC 9110 §10.2.3):
delta-seconds or an HTTP-date.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any, Final

UPSTREAM_ERROR_RETRY_AFTER_KEY: Final[str] = "retry_after_seconds"
RETRY_AFTER_HEADER: Final[str] = "retry-after"
# Hints beyond an hour are treated as noise rather than relayed.
RETRY_AFTER_MAX_SECONDS: Final[int] = 3600


def parse_retry_after(value: Any, *, now: datetime | None = None) -> int | None:
    """Whole seconds to wait, or ``None`` when absent / malformed / out of range."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    seconds: float
    if text.isdigit():
        seconds = float(text)
    else:
        try:
            moment = parsedate_to_datetime(text)
        except (TypeError, ValueError, IndexError):
            return None
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=UTC)
        seconds = (moment - (now or datetime.now(UTC))).total_seconds()
    if seconds < 0:
        return None
    rounded = math.ceil(seconds)
    if rounded > RETRY_AFTER_MAX_SECONDS:
        return None
    return rounded


def retry_after_from_headers(headers: Mapping[str, Any] | None) -> int | None:
    """Case-insensitive ``Retry-After`` lookup on a plain dict or ``httpx.Headers``."""
    if not headers:
        return None
    direct = headers.get(RETRY_AFTER_HEADER)
    if direct is None:
        for name, value in headers.items():
            if isinstance(name, str) and name.lower() == RETRY_AFTER_HEADER:
                direct = value
                break
    return parse_retry_after(direct)


def attach_retry_after(payload: dict[str, Any], headers: Mapping[str, Any] | None) -> None:
    """Add ``retry_after_seconds`` to ``payload`` when the headers carry a usable hint."""
    seconds = retry_after_from_headers(headers)
    if seconds is not None:
        payload[UPSTREAM_ERROR_RETRY_AFTER_KEY] = seconds


__all__ = [
    "RETRY_AFTER_HEADER",
    "UPSTREAM_ERROR_RETRY_AFTER_KEY",
    "attach_retry_after",
    "parse_retry_after",
    "retry_after_from_headers",
]
