"""User-side breakdown and ``user_usage`` projection helpers.

Pulled out of :mod:`app.services.text_pricing_calculator` so the
calculator file stays within the project file-size budget while keeping
the user-side line shape (``actual_tokens`` / ``user_tokens`` /
``price_per_million_tokens`` / ``amount``) and the five-axis
``user_usage`` mapping in a single, easily-auditable module.

User-side semantics:

* ``user_tokens`` = ``actual_tokens × tokens_multiplier`` (integer
  string for ledger persistence; downstream services consume this as
  the authoritative "user-side usage" without needing to know the
  strategy multiplier).
* ``price_per_million_tokens`` = ``base_price × (1 + adjustment_percent / 100)``
  — the fully adjusted unit price visible to users.
* ``amount`` (per line) = ``user_tokens × price_per_million_tokens / 1e6``.
  Users can verify this directly without the billing-strategy block.
* The percentage adjustment is folded into the displayed unit price
  (not into ``user_tokens``) — it is a price knob, not a usage knob.
"""

from __future__ import annotations

from decimal import Decimal
from typing import Mapping

from stabledge_mh.services.text_pricing_keys import (
    USER_USAGE_KEY_CACHE_CREATION_1H_INPUT_TOKENS,
    USER_USAGE_KEY_CACHE_CREATION_INPUT_TOKENS,
    USER_USAGE_KEY_CACHE_READ_INPUT_TOKENS,
    USER_USAGE_KEY_INPUT_TOKENS,
    USER_USAGE_KEY_OUTPUT_TOKENS,
    USER_USAGE_KEY_REASONING_TOKENS,
)

_ZERO = Decimal("0")


def user_token_count(actual_tokens: Decimal, multiplier: Decimal) -> Decimal:
    """Scale one axis of provider tokens by the user-side multiplier.

    Multiplier is captured as ``Decimal`` so fractional billing
    multipliers (e.g. ``1.5``) round-trip without binary float drift.
    Negative or zero inputs are clamped to zero — provider tokens are
    never negative, and a zero multiplier deliberately produces zero
    user tokens (operators set ``tokens_multiplier=0`` for "give this
    call away free").
    """

    if actual_tokens <= _ZERO or multiplier <= _ZERO:
        return _ZERO
    return actual_tokens * multiplier


def project_user_usage(
    usage_numbers: Mapping[str, Decimal],
    multiplier: Decimal,
) -> dict[str, str]:
    """Produce the five-axis ``user_usage`` JSONB projection.

    The keys mirror the persisted column shape on
    ``llm_text_usage.user_usage`` and the wire shape under
    ``response.pricing.user_usage`` so downstream services can read the
    value off either side without translation.
    """

    projected = {
        USER_USAGE_KEY_INPUT_TOKENS: str(
            user_token_count(usage_numbers["billable_input_tokens"], multiplier)
        ),
        USER_USAGE_KEY_OUTPUT_TOKENS: str(
            user_token_count(usage_numbers["billable_output_tokens"], multiplier)
        ),
        USER_USAGE_KEY_REASONING_TOKENS: str(
            user_token_count(usage_numbers["reasoning_tokens"], multiplier)
        ),
        USER_USAGE_KEY_CACHE_CREATION_INPUT_TOKENS: str(
            user_token_count(usage_numbers["cache_creation_input_tokens"], multiplier)
        ),
        USER_USAGE_KEY_CACHE_READ_INPUT_TOKENS: str(
            user_token_count(usage_numbers["cache_read_input_tokens"], multiplier)
        ),
    }
    # The 1h part of ``cache_creation_input_tokens`` (already inside
    # that total), only when the call wrote any 1h cache.
    one_hour = usage_numbers.get(USER_USAGE_KEY_CACHE_CREATION_1H_INPUT_TOKENS, _ZERO)
    if one_hour > _ZERO:
        projected[USER_USAGE_KEY_CACHE_CREATION_1H_INPUT_TOKENS] = str(
            user_token_count(one_hour, multiplier)
        )
    return projected


def user_breakdown_line(
    *,
    actual_tokens: Decimal,
    multiplier: Decimal,
    price_per_million: Decimal,
    amount: Decimal,
) -> dict[str, str]:
    """One line of the user-side breakdown.

    Carries the actual provider token count, the strategy-multiplied
    user token count, and the adjustment-inclusive unit price so that
    ``amount = user_tokens × price_per_million_tokens / 1e6`` holds
    exactly — no hidden factors.
    """

    return {
        "actual_tokens": str(actual_tokens),
        "user_tokens": str(user_token_count(actual_tokens, multiplier)),
        "price_per_million_tokens": str(price_per_million),
        "amount": str(amount),
    }


__all__ = [
    "project_user_usage",
    "user_breakdown_line",
    "user_token_count",
]
