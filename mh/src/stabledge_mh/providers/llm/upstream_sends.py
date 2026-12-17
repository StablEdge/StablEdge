"""How many upstream HTTP requests an adapter may send for one key attempt.

Each adapter that can give a bound declares it as the class attribute
``upstream_sends_per_attempt`` (non-streaming calls): 1 for one direct request,
2 for an adapter that resends once (for example after a thinking-signature
rejection), ``1 + PROVIDER_SDK_MAX_RETRIES`` for an SDK client with built-in
retries. The per-call bound multiplies it by the key attempts
(``app.services.upstream_attempt_limits.max_upstream_sends_per_call``).

An adapter without the attribute has no bound: callers treat that as unknown,
never as one.
"""

from __future__ import annotations

from typing import Final

UPSTREAM_SENDS_PER_ATTEMPT_ATTR: Final[str] = "upstream_sends_per_attempt"


def declared_sends_per_attempt(adapter: object | None) -> int | None:
    """The adapter's declaration, or ``None`` when it has none (or an invalid one)."""
    if adapter is None:
        return None
    value = getattr(adapter, UPSTREAM_SENDS_PER_ATTEMPT_ATTR, None)
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value


__all__ = ["UPSTREAM_SENDS_PER_ATTEMPT_ATTR", "declared_sends_per_attempt"]
