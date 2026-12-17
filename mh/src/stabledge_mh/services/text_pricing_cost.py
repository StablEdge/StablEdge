"""Cost-side text-call pricing computation (dual-ledger, migration 021).

Pre-021 the text pricing calculator only produced a user-side billing
amount (the sell side derived from the ``pricing`` table). The dual
ledger introduced by migration 021 keeps that user-side computation
intact but additionally captures a *cost-side* line per call so
``llm_text_usage`` can answer both "what did we charge?" and "what did
running this call cost us?" on the same row.

Cost-side scope:

* Reads from :class:`app.services.llm_cost_pricing.CostTokenPricing`
  (parsed from ``model_config.cost_token_pricing``).
* Multiplies actual provider tokens (NOT ``tokens_multiplier`` × ...) by
  the per-million-token cost prices.
* Does NOT apply ``tokens_price_adjustment_percent`` — that is a
  user-side sell adjustment, not a cost adjustment.

Keeping this helper in its own module preserves the file-size budget on
:mod:`app.services.text_pricing_calculator` and keeps cost / user
arithmetic visually separated so reviewers can audit each side in
isolation.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Mapping

from stabledge_mh.services.llm_cost_pricing import CostTokenPricing
from stabledge_mh.services.text_pricing_cache_ttl import (
    USAGE_NUMBER_CACHE_CREATION_1H,
    USAGE_NUMBER_CACHE_CREATION_5M,
    cost_cache_creation_1h_price,
)
from stabledge_mh.services.text_pricing_keys import (
    COST_PRICING_PRICE_KEY_CACHE_CREATION_1H_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_CACHE_CREATION_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_CACHE_READ_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_OUTPUT_TOKENS,
    COST_PRICING_PRICE_KEY_REASONING_TOKENS,
    COST_PRICING_PRICE_KEY_TOTAL_TOKENS,
)

_PER_MILLION = Decimal("1000000")
_ZERO = Decimal("0")


@dataclass(slots=True, frozen=True)
class CostComputation:
    """Cost-side billing result for one text call.

    :ivar amount: total cost-side amount across the five token axes.
        ``Decimal('0')`` when ``model.cost_token_pricing`` is unset or
        every axis is zero — never ``None`` so the persistence layer
        can write a deterministic value.
    :ivar currency: cost-side currency copied from
        ``cost_token_pricing.currency``; ``None`` when cost pricing was
        not configured (so the application service can store NULL).
    :ivar breakdown: per-axis ``{tokens, price_per_million_tokens,
        amount}`` mapping for audit; empty dict when cost pricing was
        not configured.
    """

    amount: Decimal
    currency: str | None
    breakdown: dict[str, Any] = field(default_factory=dict)


def compute_cost_amount(
    cost_pricing: CostTokenPricing | None,
    usage_numbers: Mapping[str, Decimal],
) -> CostComputation:
    """Compute cost-side amount + breakdown for one call.

    ``usage_numbers`` is the same five-axis figure dict already produced
    by :func:`app.services.text_pricing_calculator._extract_usage_numbers`.
    The cost rate sheet on ``model_config.cost_token_pricing.prices``
    has **five disjoint per-million prices** (input / output / reasoning
    / cache_creation / cache_read). To avoid double-counting tokens
    that providers report under a "parent" axis (e.g. Anthropic returns
    cache creation tokens both in ``input_tokens`` and in
    ``cache_creation_input_tokens``; OpenAI returns reasoning tokens
    inside ``output_tokens``), we multiply each cost price by the
    **billable** per-axis figure produced by the calculator's
    extractor, which already does the mutual-exclusion math:

    * ``billable_input_tokens``  = ``input_tokens`` minus the
      cache creation / read tokens when the provider rolled them
      into the input total.
    * ``billable_output_tokens`` = ``output_tokens`` minus
      ``reasoning_tokens`` (which is priced separately).
    * Cache / reasoning axes are passed through as-is — they map 1:1
      to their own per-million price.

    Strategy adjustments (``tokens_multiplier`` and
    ``tokens_price_adjustment_percent``) are user-side sell knobs and
    are intentionally **not** applied here; cost is what we owe the
    provider, not what we charge the user.

    :param cost_pricing: parsed cost-side rate sheet, or ``None`` when
        unconfigured.
    :param usage_numbers: usage-axis figures keyed by the
        ``billable_input_tokens`` / ``billable_output_tokens`` /
        ``reasoning_tokens`` / ``cache_creation_input_tokens`` /
        ``cache_read_input_tokens`` shape used by the calculator.
    :return: :class:`CostComputation` snapshot.
    """

    if cost_pricing is None:
        return CostComputation(amount=_ZERO, currency=None, breakdown={})

    axes: tuple[tuple[str, Decimal, Decimal], ...] = (
        (
            COST_PRICING_PRICE_KEY_INPUT_TOKENS,
            usage_numbers["billable_input_tokens"],
            cost_pricing.input_tokens,
        ),
        (
            COST_PRICING_PRICE_KEY_OUTPUT_TOKENS,
            usage_numbers["billable_output_tokens"],
            cost_pricing.output_tokens,
        ),
        (
            COST_PRICING_PRICE_KEY_REASONING_TOKENS,
            usage_numbers["reasoning_tokens"],
            cost_pricing.reasoning_tokens,
        ),
        (
            # Non-1h part of the write (the total when there is no split).
            COST_PRICING_PRICE_KEY_CACHE_CREATION_INPUT_TOKENS,
            usage_numbers.get(
                USAGE_NUMBER_CACHE_CREATION_5M, usage_numbers["cache_creation_input_tokens"]
            ),
            cost_pricing.cache_creation_input_tokens,
        ),
        (
            COST_PRICING_PRICE_KEY_CACHE_READ_INPUT_TOKENS,
            usage_numbers["cache_read_input_tokens"],
            cost_pricing.cache_read_input_tokens,
        ),
    )
    one_hour = usage_numbers.get(USAGE_NUMBER_CACHE_CREATION_1H, _ZERO)
    if one_hour > _ZERO:
        axes += (
            (
                COST_PRICING_PRICE_KEY_CACHE_CREATION_1H_INPUT_TOKENS,
                one_hour,
                cost_cache_creation_1h_price(
                    cost_pricing.cache_creation_1h_input_tokens,
                    cost_pricing.cache_creation_input_tokens,
                    quantity=one_hour,
                ),
            ),
        )
    if cost_pricing.total_tokens is not None:
        axes += (
            (
                COST_PRICING_PRICE_KEY_TOTAL_TOKENS,
                usage_numbers["total_tokens"],
                cost_pricing.total_tokens,
            ),
        )

    breakdown: dict[str, Any] = {}
    total = _ZERO
    for axis_key, tokens, price in axes:
        line_amount = _cost_line_amount(price, tokens)
        breakdown[axis_key] = {
            "tokens": str(tokens),
            "price_per_million_tokens": str(price),
            "amount": str(line_amount),
        }
        total += line_amount

    return CostComputation(
        amount=total,
        currency=cost_pricing.currency,
        breakdown=breakdown,
    )


def _cost_line_amount(price_per_million: Decimal, tokens: Decimal) -> Decimal:
    """Single-axis cost arithmetic (cost-side never scales by strategy)."""

    if price_per_million <= _ZERO or tokens <= _ZERO:
        return _ZERO
    return (price_per_million * tokens) / _PER_MILLION


__all__ = [
    "CostComputation",
    "compute_cost_amount",
]
