"""LLM text pricing rule resolution.

Splits the pricing-rule selection logic out of
:mod:`app.services.text_pricing_calculator` so the calculator file
stays close to the project's per-file size budget while keeping each
step (base price, tier override, variant override, decimal parsing)
in its own small function.

Resolution order, matching the documented calculation priority:

1. ``PricingRecord`` first-class columns for input/output/thoughts
   and the cache creation / read prices promoted by migration 013.
2. ``extra_config`` legacy aliases (kept as a compatibility source
   so existing rows do not require a re-input).
3. ``input_token_tiers`` override the per-axis prices when the
   request's input token count falls inside a tier window.
4. ``billing_variants`` override prices when ``usage.billing_variant``
   (or its legacy ``mode`` alias) matches a configured variant key.

``cache_storage`` only flows through ``extra_config`` because the
plan deliberately keeps the cache-storage token-hour price out of
the first-class columns.
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from decimal import Decimal
from typing import Any

from stabledge_mh.domain.models.pricing_policy import PriceOverrides
from stabledge_mh.repo.pricing_repository import PricingRecord
from stabledge_mh.services.text_pricing_keys import (
    CACHE_CREATION_1H_PRICE_KEY_ALIASES,
    CACHE_CREATION_PRICE_KEY_ALIASES,
    CACHE_READ_PRICE_KEY_ALIASES,
    CACHE_STORAGE_PRICE_KEY_ALIASES,
    EFFECTIVE_PRICE_KEY_CACHE_CREATION,
    EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H,
    EFFECTIVE_PRICE_KEY_CACHE_READ,
    EFFECTIVE_PRICE_KEY_CACHE_STORAGE,
    EFFECTIVE_PRICE_KEY_INPUT,
    EFFECTIVE_PRICE_KEY_OUTPUT,
    EFFECTIVE_PRICE_KEY_THOUGHTS,
    EFFECTIVE_PRICE_KEY_TOTAL,
    EXTRA_CONFIG_BILLING_VARIANTS_KEY,
    EXTRA_CONFIG_INPUT_TOKEN_TIERS_KEY,
    INPUT_PRICE_KEY_ALIASES,
    OUTPUT_PRICE_KEY_ALIASES,
    THOUGHTS_PRICE_KEY_ALIASES,
    TIER_MAX_INPUT_TOKENS_KEY,
    TIER_MIN_INPUT_TOKENS_KEY,
    USAGE_BILLING_VARIANT_KEY,
    USAGE_MODE_KEY,
)

logger = logging.getLogger("model_hub.text_pricing_calculator")

EffectivePrices = dict[str, Decimal | None]


def resolve_effective_prices(
    rule: PricingRecord,
    usage: Mapping[str, Any],
    usage_numbers: Mapping[str, Decimal],
    policy_prices: PriceOverrides | None = None,
    *,
    trace: list[str] | None = None,
    policy_stages: tuple[str, ...] = (),
) -> EffectivePrices:
    """Compose the per-axis price map for ``rule`` and the current call.

    Built in three stages: base columns + ``extra_config`` fallback,
    then optional input-token tier override, then optional billing
    variant override. The fallback into ``extra_config`` keeps legacy
    rows working until they are re-upserted with the new SQL columns.
    """
    base = _base_prices(rule)
    if trace is not None:
        trace.append("base")
    extra = dict(rule.extra_config or {})

    tier = _select_input_token_tier(extra, usage_numbers["input_tokens"])
    if tier is not None:
        base = _merge_with_override(base, tier)
        if trace is not None:
            trace.append("legacy_input_tier")

    if policy_prices is not None:
        base = _merge_policy_override(base, policy_prices)
        if trace is not None:
            trace.extend(policy_stages)

    variant = _select_billing_variant(extra, usage)
    if variant is not None:
        base = _merge_with_override(base, variant)
        if trace is not None:
            trace.append("billing_variant")

    return base


def _merge_policy_override(
    base: EffectivePrices,
    prices: PriceOverrides,
) -> EffectivePrices:
    overlaid = dict(base)
    values = (
        (EFFECTIVE_PRICE_KEY_INPUT, prices.input),
        (EFFECTIVE_PRICE_KEY_OUTPUT, prices.output),
        (EFFECTIVE_PRICE_KEY_THOUGHTS, prices.reasoning),
        (EFFECTIVE_PRICE_KEY_CACHE_CREATION, prices.cache_creation),
        (EFFECTIVE_PRICE_KEY_CACHE_READ, prices.cache_read),
        (EFFECTIVE_PRICE_KEY_TOTAL, prices.total),
    )
    for key, value in values:
        if value is not None:
            overlaid[key] = Decimal(value)
    return overlaid


def first_decimal(mapping: Mapping[str, Any], keys: tuple[str, ...]) -> Decimal | None:
    """Return the first decimal-parseable value among ``keys``.

    Used by the calculator and tier/variant helpers to look up a
    price under multiple historical aliases.
    """
    for key in keys:
        if key not in mapping or mapping[key] is None:
            continue
        try:
            return Decimal(str(mapping[key]))
        except Exception:
            logger.warning(
                "text billing extra price is not decimal key=%s value=%r",
                key,
                mapping[key],
            )
            return None
    return None


def _base_prices(rule: PricingRecord) -> EffectivePrices:
    """First-class column prices with ``extra_config`` as fallback."""
    extra = dict(rule.extra_config or {})
    return {
        EFFECTIVE_PRICE_KEY_INPUT: _column_or_extra(
            column=rule.price_per_million_input_tokens,
            extra=extra,
            keys=INPUT_PRICE_KEY_ALIASES,
        ),
        EFFECTIVE_PRICE_KEY_OUTPUT: _column_or_extra(
            column=rule.price_per_million_output_tokens,
            extra=extra,
            keys=OUTPUT_PRICE_KEY_ALIASES,
        ),
        EFFECTIVE_PRICE_KEY_THOUGHTS: _column_or_extra(
            column=rule.price_per_million_thoughts_tokens,
            extra=extra,
            keys=THOUGHTS_PRICE_KEY_ALIASES,
        ),
        EFFECTIVE_PRICE_KEY_CACHE_CREATION: _column_or_extra(
            column=rule.price_per_million_cache_creation_input_tokens,
            extra=extra,
            keys=CACHE_CREATION_PRICE_KEY_ALIASES,
        ),
        EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H: _column_or_extra(
            column=rule.price_per_million_cache_creation_1h_input_tokens,
            extra=extra,
            keys=CACHE_CREATION_1H_PRICE_KEY_ALIASES,
        ),
        EFFECTIVE_PRICE_KEY_CACHE_READ: _column_or_extra(
            column=rule.price_per_million_cache_read_input_tokens,
            extra=extra,
            keys=CACHE_READ_PRICE_KEY_ALIASES,
        ),
        # ``cache_storage`` deliberately stays as an ``extra_config``
        # rule per the documented design (advanced pricing).
        EFFECTIVE_PRICE_KEY_CACHE_STORAGE: first_decimal(extra, CACHE_STORAGE_PRICE_KEY_ALIASES),
    }


def _column_or_extra(
    *,
    column: Decimal | None,
    extra: Mapping[str, Any],
    keys: tuple[str, ...],
) -> Decimal | None:
    """Prefer the SQL column, fall back to ``extra_config`` aliases."""
    if column is not None:
        return Decimal(column)
    return first_decimal(extra, keys)


def _select_input_token_tier(
    extra_config: Mapping[str, Any],
    input_tokens: Decimal,
) -> Mapping[str, Any] | None:
    tiers = extra_config.get(EXTRA_CONFIG_INPUT_TOKEN_TIERS_KEY)
    if not isinstance(tiers, list):
        return None
    for tier in tiers:
        if not isinstance(tier, Mapping):
            continue
        min_tokens = _safe_decimal(tier.get(TIER_MIN_INPUT_TOKENS_KEY))
        raw_max = tier.get(TIER_MAX_INPUT_TOKENS_KEY)
        max_tokens = None if raw_max is None else _safe_decimal(raw_max)
        if input_tokens >= min_tokens and (max_tokens is None or input_tokens < max_tokens):
            return tier
    return None


def _select_billing_variant(
    extra_config: Mapping[str, Any],
    usage: Mapping[str, Any],
) -> Mapping[str, Any] | None:
    raw_name = usage.get(USAGE_BILLING_VARIANT_KEY) or usage.get(USAGE_MODE_KEY)
    if not isinstance(raw_name, str):
        return None
    variant_name = raw_name.strip()
    if not variant_name:
        return None
    variants = extra_config.get(EXTRA_CONFIG_BILLING_VARIANTS_KEY)
    if not isinstance(variants, Mapping):
        return None
    candidate = variants.get(variant_name)
    return candidate if isinstance(candidate, Mapping) else None


def _merge_with_override(
    base: EffectivePrices,
    override: Mapping[str, Any],
) -> EffectivePrices:
    """Overlay tier/variant prices on top of ``base``.

    Each axis falls through to ``base`` when the override mapping
    omits or fails to parse the corresponding key, so partial
    overrides do not erase the already-resolved base price.
    """
    overlaid: EffectivePrices = dict(base)
    overrides_by_axis = (
        (EFFECTIVE_PRICE_KEY_INPUT, INPUT_PRICE_KEY_ALIASES),
        (EFFECTIVE_PRICE_KEY_OUTPUT, OUTPUT_PRICE_KEY_ALIASES),
        (EFFECTIVE_PRICE_KEY_THOUGHTS, THOUGHTS_PRICE_KEY_ALIASES),
        (EFFECTIVE_PRICE_KEY_CACHE_CREATION, CACHE_CREATION_PRICE_KEY_ALIASES),
        (EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H, CACHE_CREATION_1H_PRICE_KEY_ALIASES),
        (EFFECTIVE_PRICE_KEY_CACHE_READ, CACHE_READ_PRICE_KEY_ALIASES),
        (EFFECTIVE_PRICE_KEY_CACHE_STORAGE, CACHE_STORAGE_PRICE_KEY_ALIASES),
    )
    for axis_key, key_aliases in overrides_by_axis:
        override_value = first_decimal(override, key_aliases)
        if override_value is not None:
            overlaid[axis_key] = override_value
    return overlaid


def _safe_decimal(value: Any) -> Decimal:
    """Parse arbitrary tier numeric values without raising."""
    if value is None:
        return Decimal("0")
    try:
        parsed = Decimal(str(value))
    except Exception:
        return Decimal("0")
    return max(Decimal("0"), parsed)


__all__ = [
    "EffectivePrices",
    "resolve_effective_prices",
    "first_decimal",
]
