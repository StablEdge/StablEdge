"""Per-request upstream attempt caps shared by the text key-failover loops.

The service layer owns key failover (AGENTS.md: adapters never pick keys), so
the cap is applied there, provider-agnostically, on the priority-ordered
credential list returned by ``CredentialResolver``. See
``MAX_KEY_ATTEMPTS_PER_REQUEST`` in ``app.config.constants`` for the
worst-case call formula across the key loop and SDK retries.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypeVar

from stabledge_mh.config import constants

_CredentialT = TypeVar("_CredentialT")


def max_key_attempts_per_request() -> int:
    """Current per-request key attempt budget (read at call time)."""
    return max(0, constants.MAX_KEY_ATTEMPTS_PER_REQUEST)


def limit_key_attempts(credentials: Sequence[_CredentialT]) -> list[_CredentialT]:
    """Keep the first ``MAX_KEY_ATTEMPTS_PER_REQUEST`` credentials, in order.

    Pools smaller than the cap are returned whole; the order (priority) is
    preserved so the cap only drops the lowest-priority tail.
    """
    return list(credentials[: max_key_attempts_per_request()])


def remaining_key_attempts(attempts_used: int) -> int:
    """Attempts still allowed for a request that already dispatched ``attempts_used``."""
    return max(0, max_key_attempts_per_request() - attempts_used)


def max_upstream_sends_per_call(credential_count: int, sends_per_attempt: int | None) -> int | None:
    """Most upstream HTTP requests one non-streaming messages call can send.

    ``(min(credentials, key budget) + max_tokens resends) x sends per attempt``
    (formula in ``app.config.constants``). ``None`` when the adapter declares
    nothing or no credential can be tried (nothing would be sent).
    """
    if sends_per_attempt is None or sends_per_attempt <= 0:
        return None
    keys = min(credential_count, max_key_attempts_per_request())
    if keys <= 0:
        return None
    return (keys + max(0, constants.MAX_TOKENS_RETRIES_PER_CALL)) * sends_per_attempt


__all__ = [
    "limit_key_attempts",
    "max_key_attempts_per_request",
    "max_upstream_sends_per_call",
    "remaining_key_attempts",
]
