"""Cost-side pricing snapshot derived from ``model_config.cost_token_pricing``.

This module owns the *parsing* of the cost-side JSONB blob into a
strongly-typed :class:`CostTokenPricing` value object that the
:mod:`app.services.text_pricing_calculator` consumes during the dual
ledger computation introduced by migration 021. Keeping the JSONB →
dataclass translation in one place ensures:

* The five token-axis spellings come from
  :mod:`app.services.text_pricing_keys` (no string literals in the
  calculator).
* The header (``currency`` / ``unit``) is whitelisted against
  :data:`app.config.constants.LLM_COST_PRICING_CURRENCY_WHITELIST` /
  :data:`app.config.constants.LLM_COST_PRICING_UNIT_WHITELIST` so a
  caller that bypassed the API schema (e.g. direct SQL repair) cannot
  poison runtime calculations.
* Missing / empty configurations short-circuit to ``None`` so the
  calculator can fall back to "cost-side disabled" cleanly instead of
  silently treating an empty dict as zero prices.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Mapping

from stabledge_mh.config.constants import (
    LLM_COST_PRICING_CURRENCY_WHITELIST,
    LLM_COST_PRICING_UNIT_WHITELIST,
)
from stabledge_mh.domain.models.pricing_policy import PriceOverrides
from stabledge_mh.services.text_pricing_keys import (
    COST_PRICING_HEADER_CURRENCY_KEY,
    COST_PRICING_HEADER_UNIT_KEY,
    COST_PRICING_PRICE_KEY_CACHE_CREATION_1H_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_CACHE_CREATION_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_CACHE_READ_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_INPUT_TOKENS,
    COST_PRICING_PRICE_KEY_OUTPUT_TOKENS,
    COST_PRICING_PRICE_KEY_REASONING_TOKENS,
    COST_PRICING_PRICES_SUBTREE_KEY,
)

# Dedicated child of the model-hub logger tree so operators can route
# cost-pricing config warnings to a separate sink (e.g. on-call alerts
# for misconfigured rate sheets) without touching the noisy billing
# INFO stream.
logger = logging.getLogger("model_hub.cost_pricing")

_ZERO = Decimal("0")
# Reasons a non-empty ``cost_token_pricing`` JSONB document gets
# rejected. Surfaced via ``logger.warning`` so operators can grep for
# "cost_pricing rejected reason=…" and immediately see why a model's
# cost-side ledger is silently turning into NULL.
_REJECT_CURRENCY_MISSING = "currency_missing_or_empty"
_REJECT_CURRENCY_NOT_WHITELISTED = "currency_not_whitelisted"
_REJECT_UNIT_MISSING = "unit_missing_or_empty"
_REJECT_UNIT_NOT_WHITELISTED = "unit_not_whitelisted"
_REJECT_PRICES_SUBTREE_NOT_MAPPING = "prices_subtree_not_mapping"


@dataclass(slots=True, frozen=True)
class CostTokenPricing:
    """Per-million-token *cost-side* pricing for one LLM model.

    Mirrors the validated JSONB shape persisted in
    ``model_config.cost_token_pricing`` (post migrations 012 + 020).
    Pricing units are always per-million tokens — the unit attribute is
    kept for forward compatibility but enforced as a single literal by
    the whitelist today.

    :ivar currency: cost-side currency (``CNY`` / ``USD`` today;
        independent from the user-side ``pricing.currency``).
    :ivar unit: cost pricing unit; currently fixed to
        ``per_million_tokens``.
    :ivar input_tokens: cost per million input tokens.
    :ivar output_tokens: cost per million output tokens.
    :ivar reasoning_tokens: cost per million reasoning (thinking) tokens.
    :ivar cache_creation_input_tokens: cost per million prompt-cache
        creation tokens.
    :ivar cache_read_input_tokens: cost per million prompt-cache read
        tokens.
    :ivar cache_creation_1h_input_tokens: cost per million 1h-duration
        cache-write tokens; ``None`` = priced as a cache write.
    """

    currency: str
    unit: str
    input_tokens: Decimal
    output_tokens: Decimal
    reasoning_tokens: Decimal
    cache_creation_input_tokens: Decimal
    cache_read_input_tokens: Decimal
    total_tokens: Decimal | None = None
    cache_creation_1h_input_tokens: Decimal | None = None


def parse_cost_token_pricing(raw: Mapping[str, Any] | None) -> CostTokenPricing | None:
    """Translate the persisted JSONB blob into :class:`CostTokenPricing`.

    Returns ``None`` for the "not configured" sentinel (``None`` or
    empty dict). Any structural mismatch (missing header, unknown
    currency, malformed price subtree) is reported as ``None`` as well:
    the cost side is a best-effort internal ledger, and the user side
    must keep working even when an operator has not finished filling
    out the cost prices. Validators in
    :mod:`app.api.schemas.request.llm_model_config` reject malformed
    *new* writes; this parser only has to be defensive against legacy
    rows that pre-date the strict header.

    :param raw: persisted JSONB document (already JSON-decoded into a
        Python mapping by SQLAlchemy).
    :return: structured snapshot, or ``None`` when the model has no
        usable cost-side configuration.
    """

    if not raw:
        return None
    currency = _string_field(raw, COST_PRICING_HEADER_CURRENCY_KEY)
    if currency is None:
        _warn_rejected(raw, _REJECT_CURRENCY_MISSING)
        return None
    if currency not in LLM_COST_PRICING_CURRENCY_WHITELIST:
        _warn_rejected(raw, _REJECT_CURRENCY_NOT_WHITELISTED, value=currency)
        return None
    unit = _string_field(raw, COST_PRICING_HEADER_UNIT_KEY)
    if unit is None:
        _warn_rejected(raw, _REJECT_UNIT_MISSING)
        return None
    if unit not in LLM_COST_PRICING_UNIT_WHITELIST:
        _warn_rejected(raw, _REJECT_UNIT_NOT_WHITELISTED, value=unit)
        return None
    prices_raw = raw.get(COST_PRICING_PRICES_SUBTREE_KEY)
    if not isinstance(prices_raw, Mapping):
        _warn_rejected(raw, _REJECT_PRICES_SUBTREE_NOT_MAPPING)
        return None
    return CostTokenPricing(
        currency=currency,
        unit=unit,
        input_tokens=_decimal_price(prices_raw.get(COST_PRICING_PRICE_KEY_INPUT_TOKENS)),
        output_tokens=_decimal_price(prices_raw.get(COST_PRICING_PRICE_KEY_OUTPUT_TOKENS)),
        reasoning_tokens=_decimal_price(prices_raw.get(COST_PRICING_PRICE_KEY_REASONING_TOKENS)),
        cache_creation_input_tokens=_decimal_price(
            prices_raw.get(COST_PRICING_PRICE_KEY_CACHE_CREATION_INPUT_TOKENS)
        ),
        cache_read_input_tokens=_decimal_price(
            prices_raw.get(COST_PRICING_PRICE_KEY_CACHE_READ_INPUT_TOKENS)
        ),
        cache_creation_1h_input_tokens=(
            _decimal_price(prices_raw.get(COST_PRICING_PRICE_KEY_CACHE_CREATION_1H_INPUT_TOKENS))
            if prices_raw.get(COST_PRICING_PRICE_KEY_CACHE_CREATION_1H_INPUT_TOKENS) is not None
            else None
        ),
    )


def apply_cost_price_overrides(
    base: CostTokenPricing | None,
    overrides: PriceOverrides | None,
) -> CostTokenPricing | None:
    """Overlay policy-declared axes while preserving cost headers and omissions."""

    if base is None or overrides is None:
        return base
    return CostTokenPricing(
        currency=base.currency,
        unit=base.unit,
        input_tokens=overrides.input if overrides.input is not None else base.input_tokens,
        output_tokens=overrides.output if overrides.output is not None else base.output_tokens,
        reasoning_tokens=overrides.reasoning
        if overrides.reasoning is not None
        else base.reasoning_tokens,
        cache_creation_input_tokens=overrides.cache_creation
        if overrides.cache_creation is not None
        else base.cache_creation_input_tokens,
        cache_read_input_tokens=overrides.cache_read
        if overrides.cache_read is not None
        else base.cache_read_input_tokens,
        total_tokens=overrides.total if overrides.total is not None else base.total_tokens,
        # Policies carry no 1h axis yet; the base 1h cost price stays.
        cache_creation_1h_input_tokens=base.cache_creation_1h_input_tokens,
    )


def _warn_rejected(
    raw: Mapping[str, Any],
    reason: str,
    *,
    value: Any = None,
) -> None:
    """Surface a non-empty-but-unusable ``cost_token_pricing`` document.

    A non-empty payload that fails validation is operationally distinct
    from "not configured" — somebody **tried** to set cost pricing and
    we silently disabled it. Logging at WARNING level keeps the failure
    visible in the operator dashboards without raising; the dual-ledger
    contract treats the cost side as best-effort, so we never want a
    bad cost config to break user-side traffic.

    The ``raw`` document may contain operator-supplied values; we only
    log the structural shape (header key presence + whitelisted value
    string for explicit mismatches) to avoid spilling arbitrary JSONB
    contents into the log stream.
    """

    logger.warning(
        "cost_pricing rejected reason=%s value=%r "
        "currency_present=%s unit_present=%s prices_present=%s",
        reason,
        value,
        COST_PRICING_HEADER_CURRENCY_KEY in raw,
        COST_PRICING_HEADER_UNIT_KEY in raw,
        COST_PRICING_PRICES_SUBTREE_KEY in raw,
    )


def _string_field(raw: Mapping[str, Any], key: str) -> str | None:
    value = raw.get(key)
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    return text


def _decimal_price(value: Any) -> Decimal:
    """Coerce one cost-price cell to a non-negative ``Decimal``.

    Legacy rows may carry numeric strings, native ``int``, or
    ``Decimal``; PostgreSQL JSONB serialises numbers as JSON numbers, so
    SQLAlchemy hands us native ``int`` / ``float`` after decoding.
    Going through ``Decimal(str(...))`` keeps full precision for
    serialised string values while accepting native numerics. Negative
    or unparseable cells fall back to ``0`` to keep the calculator
    deterministic.
    """

    if value is None:
        return _ZERO
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError, TypeError):
        return _ZERO
    if amount < _ZERO:
        return _ZERO
    return amount


__all__ = [
    "CostTokenPricing",
    "apply_cost_price_overrides",
    "parse_cost_token_pricing",
]
