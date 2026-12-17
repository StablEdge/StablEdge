"""Central pure structural and dual-ledger validation for pricing policies."""

from __future__ import annotations

import re
from decimal import Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from stabledge_mh.config.pricing_policy_constants import (
    PRICING_POLICY_ACTOR_MAX_LENGTH,
    PRICING_POLICY_COST_UNIT,
    PRICING_POLICY_DIMENSION_ID_MAX_LENGTH,
    PRICING_POLICY_DIMENSION_ID_PATTERN,
    PRICING_POLICY_DISPLAY_NAME_MAX_LENGTH,
    PRICING_POLICY_PRICE_DECIMAL_PLACES,
    PRICING_POLICY_PRICE_MAX_DIGITS,
    PRICING_POLICY_WEEKDAY_COUNT,
    PRICING_POLICY_WEEKDAY_MASK_MAX,
    PRICING_POLICY_WEEKDAY_MASK_MIN,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.pricing_policy_status_enum import PricingPolicyStatusEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.pricing_policy import PriceOverrides, PricingPolicy
from stabledge_mh.services.pricing_policy_validation_context import (
    PricingPolicyValidationContext,
)

_POLICY_STATUSES = frozenset(item.value for item in PricingPolicyStatusEnum)
_PRICE_AXES = ("input", "output", "reasoning", "cache_creation", "cache_read", "total")
_CORE_PRICE_AXES = _PRICE_AXES[:-1]


def validate_pricing_policy(
    policy: PricingPolicy,
    context: PricingPolicyValidationContext | None = None,
) -> None:
    if policy.revision < 0:
        _invalid("pricing policy revision must be non-negative")
    if policy.status not in _POLICY_STATUSES:
        _invalid("pricing policy status is invalid")
    _validate_effective_window(policy)
    try:
        ZoneInfo(policy.timezone)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise _error("pricing policy timezone must be a valid IANA name") from exc
    _validate_bands(policy)
    _validate_tiers(policy)
    if context is not None:
        _validate_ledger_context(policy, context)


def _validate_effective_window(policy: PricingPolicy) -> None:
    for value in (policy.effective_from_utc, policy.effective_to_utc):
        if value is not None and (
            value.tzinfo is None
            or value.utcoffset() is None
            or value.utcoffset().total_seconds() != 0
        ):
            _invalid("pricing policy effective timestamps must use UTC")
    if (
        policy.effective_from_utc is not None
        and policy.effective_to_utc is not None
        and policy.effective_from_utc >= policy.effective_to_utc
    ):
        _invalid("pricing policy effective window must be non-empty")


def validate_pricing_policy_update(
    policy: PricingPolicy,
    *,
    expected_revision: int,
    actor: str | None,
    context: PricingPolicyValidationContext | None,
) -> None:
    if expected_revision < 0:
        _invalid("revision must be non-negative")
    if actor is not None and (
        actor != actor.strip() or not actor or len(actor) > PRICING_POLICY_ACTOR_MAX_LENGTH
    ):
        _invalid("admin actor is invalid")
    validate_pricing_policy(policy, context)


def _validate_bands(policy: PricingPolicy) -> None:
    if not policy.peak_valley_enabled and policy.bands:
        _invalid("disabled peak/valley pricing cannot retain bands")
    if policy.peak_valley_enabled and not policy.bands:
        _invalid("peak/valley pricing requires at least one band")
    if not policy.bands:
        return
    _unique([item.band_id for item in policy.bands], "band_id")
    _unique([item.sort_order for item in policy.bands], "band sort_order")
    fallback = [item for item in policy.bands if item.is_fallback]
    if len(fallback) != 1:
        _invalid("pricing bands require exactly one fallback")
    occupied: dict[int, list[tuple[object, object, str]]] = {}
    for band in policy.bands:
        _identity(band.band_id, band.display_name, "band")
        if band.sort_order < 0:
            _invalid("pricing band sort_order must be non-negative")
        _prices(band.user_prices)
        _prices(band.cost_prices)
        if band.is_fallback and band.windows:
            _invalid("fallback pricing band cannot define time windows")
        if not band.is_fallback and not band.windows:
            _invalid("non-fallback pricing band requires a time window")
        for window in band.windows:
            if not (
                PRICING_POLICY_WEEKDAY_MASK_MIN
                <= window.weekday_mask
                <= PRICING_POLICY_WEEKDAY_MASK_MAX
            ):
                _invalid("weekday_mask must be between 1 and 127")
            if window.local_start >= window.local_end:
                _invalid("cross-day pricing time windows are not supported")
            if (
                window.local_start.utcoffset() is not None
                or window.local_end.utcoffset() is not None
            ):
                _invalid("pricing time windows must use naive local times")
            _reserve_window(occupied, band.band_id, window)


def _reserve_window(occupied: dict, band_id: str, window) -> None:
    for weekday in range(PRICING_POLICY_WEEKDAY_COUNT):
        if not window.weekday_mask & (1 << weekday):
            continue
        existing = occupied.setdefault(weekday, [])
        for start, end, existing_band in existing:
            if window.local_start < end and start < window.local_end:
                _invalid(
                    f"pricing time windows overlap for bands '{existing_band}' and '{band_id}'"
                )
        existing.append((window.local_start, window.local_end, band_id))


def _validate_tiers(policy: PricingPolicy) -> None:
    if not policy.context_tiers_enabled and policy.context_tiers:
        _invalid("disabled context pricing cannot retain tiers")
    if policy.context_tiers_enabled and not policy.context_tiers:
        _invalid("context pricing requires at least one tier")
    if not policy.context_tiers:
        return
    _unique([item.tier_id for item in policy.context_tiers], "tier_id")
    _unique([item.sort_order for item in policy.context_tiers], "tier sort_order")
    if sum(item.is_default for item in policy.context_tiers) != 1:
        _invalid("context pricing tiers require exactly one default")
    previous_max = 0
    for tier in sorted(policy.context_tiers, key=lambda item: item.sort_order):
        _identity(tier.tier_id, tier.display_name, "tier")
        if tier.max_context_tokens <= previous_max:
            _invalid("context tier max_context_tokens must strictly increase by sort_order")
        if tier.sort_order < 0:
            _invalid("context tier sort_order must be non-negative")
        previous_max = tier.max_context_tokens
        _prices(tier.user_prices)
        _prices(tier.cost_prices)


def _identity(identifier: str, display_name: str, kind: str) -> None:
    if (
        len(identifier) > PRICING_POLICY_DIMENSION_ID_MAX_LENGTH
        or re.fullmatch(PRICING_POLICY_DIMENSION_ID_PATTERN, identifier) is None
    ):
        _invalid(f"{kind}_id is invalid")
    if not display_name.strip() or len(display_name) > PRICING_POLICY_DISPLAY_NAME_MAX_LENGTH:
        _invalid(f"{kind} display_name is invalid")


def _prices(prices: PriceOverrides) -> None:
    for axis in _PRICE_AXES:
        value = getattr(prices, axis)
        if value is None:
            continue
        _price_value(Decimal(value))


def _price_value(decimal: Decimal) -> None:
    if not decimal.is_finite() or decimal < 0:
        _invalid("prices must be finite and non-negative")
    _, digits, exponent = decimal.as_tuple()
    if (
        max(0, -exponent) > PRICING_POLICY_PRICE_DECIMAL_PLACES
        or max(0, len(digits) + exponent)
        > PRICING_POLICY_PRICE_MAX_DIGITS - PRICING_POLICY_PRICE_DECIMAL_PLACES
    ):
        _invalid("prices exceed NUMERIC(20,8) precision")


def _validate_ledger_context(
    policy: PricingPolicy,
    context: PricingPolicyValidationContext,
) -> None:
    if not (policy.peak_valley_enabled or policy.context_tiers_enabled):
        return
    if not (context.user_currency or "").strip():
        _invalid("enabled pricing dimensions require a user pricing currency")
    if context.base_cost_prices is None:
        _invalid("enabled pricing dimensions require base cost pricing")
    if not (context.cost_currency or "").strip():
        _invalid("enabled pricing dimensions require a cost pricing currency")
    if context.cost_unit != PRICING_POLICY_COST_UNIT:
        _invalid("base cost pricing unit must be per_million_tokens")
    _prices(context.base_user_prices)
    _prices(context.base_cost_prices)
    if policy.context_tiers_enabled:
        if not context.model_max_context_tokens:
            _invalid("context pricing requires model context_window_tokens")
        if any(
            tier.max_context_tokens > context.model_max_context_tokens
            for tier in policy.context_tiers
        ):
            _invalid("context tier exceeds model context_window_tokens")
    entities = tuple(policy.bands if policy.peak_valley_enabled else ()) + tuple(
        policy.context_tiers if policy.context_tiers_enabled else ()
    )
    for item in entities:
        _dual_mapping(
            item.user_prices,
            item.cost_prices,
            context,
            getattr(item, "band_id", None) or getattr(item, "tier_id"),
        )


def _dual_mapping(
    user: PriceOverrides,
    cost: PriceOverrides,
    context: PricingPolicyValidationContext,
    dimension_id: str,
) -> None:
    user_axes = {axis for axis in _PRICE_AXES if getattr(user, axis) is not None}
    cost_axes = {axis for axis in _PRICE_AXES if getattr(cost, axis) is not None}
    if user_axes != cost_axes:
        _invalid(f"pricing dimension '{dimension_id}' must override identical user and cost axes")
    for axis in _CORE_PRICE_AXES:
        if getattr(user, axis) is None and getattr(context.base_user_prices, axis) is None:
            _invalid(f"pricing dimension '{dimension_id}' lacks user {axis} price")
        if getattr(cost, axis) is None and getattr(context.base_cost_prices, axis) is None:
            _invalid(f"pricing dimension '{dimension_id}' lacks cost {axis} price")


def _unique(values: list[object], field: str) -> None:
    if len(values) != len(set(values)):
        _invalid(f"{field} values must be unique")


def _error(message: str) -> ValidationException:
    return ValidationException(
        message,
        code=ErrorCodeEnum.PRICING_POLICY_INVALID,
        status_code=400,
    )


def _invalid(message: str) -> None:
    raise _error(message)


__all__ = ["validate_pricing_policy", "validate_pricing_policy_update"]
