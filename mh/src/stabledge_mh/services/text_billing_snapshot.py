"""Typed, reversible billing snapshot construction and replay."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Mapping

from pydantic import BaseModel, ConfigDict, field_validator

from stabledge_mh.config.text_billing_snapshot_constants import (
    TEXT_BILLING_SNAPSHOT_COST_AXES,
    TEXT_BILLING_SNAPSHOT_PER_MILLION,
    TEXT_BILLING_SNAPSHOT_STRATEGY_LEGACY_FLAT,
    TEXT_BILLING_SNAPSHOT_STRATEGY_POLICY,
    TEXT_BILLING_SNAPSHOT_STRATEGY_UNPRICED,
    TEXT_BILLING_SNAPSHOT_USER_AXES,
    TEXT_BILLING_SNAPSHOT_VERSION,
)
from stabledge_mh.services.text_pricing_calculator import (
    TextPricingComputation,
    TextPricingRequestContext,
)

_ZERO = Decimal("0")
_PER_MILLION = Decimal(TEXT_BILLING_SNAPSHOT_PER_MILLION)


class TextBillingSnapshotSchema(BaseModel):
    """Typed persisted shape; Decimal values are canonical strings."""

    model_config = ConfigDict(extra="forbid")

    version: str
    strategy: str
    billing_at_utc: str
    local_pricing_time: str
    local_utc_offset_seconds: int
    local_fold: int
    policy_timezone: str
    policy_revision: int
    band_id: str | None
    requested_context_tier_id: str | None
    effective_context_tier_id: str | None
    estimated_context_tokens: int | None
    actual_context_tokens: int
    raw_context_tokens: int = 0
    tokens_multiplier: str = "1"
    adjusted_context_tokens: str = "0"
    context_gradient_band_id: str | None = None
    context_gradient_max_tokens: int | None = None
    user_effective_prices: dict[str, str | None]
    cost_effective_prices: dict[str, str | None]
    user_currency: str | None
    cost_currency: str | None
    strategy_scalar: str
    billing_variant: str | None
    user_override_chain: list[str]
    cost_override_chain: list[str]
    quantities: dict[str, str]
    user_amount: str | None
    cost_amount: str | None

    @field_validator("user_effective_prices", "cost_effective_prices")
    @classmethod
    def validate_price_maps(cls, value: dict[str, str | None]) -> dict[str, str | None]:
        for price in value.values():
            if price is not None:
                _validated_decimal(price, non_negative=True, price_precision=True)
        return value

    @field_validator(
        "strategy_scalar",
        "tokens_multiplier",
        "adjusted_context_tokens",
    )
    @classmethod
    def validate_scalar(cls, value: str) -> str:
        _validated_decimal(value, non_negative=True)
        return value

    @field_validator("quantities")
    @classmethod
    def validate_quantities(cls, value: dict[str, str]) -> dict[str, str]:
        for quantity in value.values():
            _validated_decimal(quantity, non_negative=True)
        return value

    @field_validator("user_amount", "cost_amount")
    @classmethod
    def validate_amount(cls, value: str | None) -> str | None:
        if value is not None:
            _validated_decimal(value, non_negative=True)
        return value


@dataclass(slots=True, frozen=True)
class TextBillingSnapshot:
    version: str
    strategy: str
    billing_at_utc: str
    local_pricing_time: str
    local_utc_offset_seconds: int
    local_fold: int
    policy_timezone: str
    policy_revision: int
    band_id: str | None
    requested_context_tier_id: str | None
    effective_context_tier_id: str | None
    estimated_context_tokens: int | None
    actual_context_tokens: int
    raw_context_tokens: int
    tokens_multiplier: str
    adjusted_context_tokens: str
    context_gradient_band_id: str | None
    context_gradient_max_tokens: int | None
    user_effective_prices: dict[str, str | None]
    cost_effective_prices: dict[str, str | None]
    user_currency: str | None
    cost_currency: str | None
    strategy_scalar: str
    billing_variant: str | None
    user_override_chain: list[str]
    cost_override_chain: list[str]
    quantities: dict[str, str]
    user_amount: str | None
    cost_amount: str | None

    def to_dict(self) -> dict[str, Any]:
        payload = asdict(self)
        return TextBillingSnapshotSchema.model_validate(payload).model_dump()


@dataclass(slots=True, frozen=True)
class RecomputedBillingAmounts:
    user_amount: Decimal | None
    cost_amount: Decimal | None
    interpretation: str


def build_text_billing_snapshot(
    *,
    billing: TextPricingComputation | None,
    request_context: TextPricingRequestContext | None,
    billing_at_utc: datetime,
    requested_context_tier_id: str | None,
) -> TextBillingSnapshot:
    policy = request_context.policy if request_context is not None else None
    locked_at = policy.billing_at_utc if policy is not None else billing_at_utc
    at_utc = locked_at.astimezone(timezone.utc)
    local_at = policy.local_at if policy is not None else at_utc
    source = billing.snapshot if billing is not None else {}
    policy_meta = source.get("pricing_policy", {})
    quantities = {key: str(value) for key, value in dict(source.get("usage", {})).items()}
    actual_context = int(Decimal(quantities.get("input_tokens", "0")))
    raw_context = int(Decimal(policy_meta.get("raw_context_tokens", actual_context)))
    strategy_meta = dict(source.get("billing_strategy", {}))
    multiplier = str(strategy_meta.get("tokens_multiplier", "1"))
    adjusted_context = str(
        policy_meta.get(
            "adjusted_context_tokens",
            Decimal(raw_context) * Decimal(multiplier),
        )
    )
    strategy = _snapshot_strategy(policy, billing)
    return TextBillingSnapshot(
        version=TEXT_BILLING_SNAPSHOT_VERSION,
        strategy=strategy,
        billing_at_utc=at_utc.isoformat(),
        local_pricing_time=local_at.isoformat(),
        local_utc_offset_seconds=int((local_at.utcoffset() or timedelta(0)).total_seconds()),
        local_fold=int(local_at.fold),
        policy_timezone=policy.policy_timezone if policy is not None else "UTC",
        policy_revision=policy.policy_revision if policy is not None else 0,
        band_id=policy.band_id if policy is not None else None,
        requested_context_tier_id=requested_context_tier_id,
        effective_context_tier_id=policy_meta.get("context_gradient_band_id"),
        estimated_context_tokens=(policy.estimated_context_tokens if policy is not None else None),
        actual_context_tokens=actual_context,
        raw_context_tokens=raw_context,
        tokens_multiplier=multiplier,
        adjusted_context_tokens=adjusted_context,
        context_gradient_band_id=policy_meta.get("context_gradient_band_id"),
        context_gradient_max_tokens=policy_meta.get("context_gradient_max_tokens"),
        user_effective_prices=_user_prices(source),
        cost_effective_prices=_cost_prices(source),
        user_currency=billing.currency if billing is not None else None,
        cost_currency=billing.cost_currency if billing is not None else None,
        strategy_scalar=str(strategy_meta.get("strategy_scalar", "1")),
        billing_variant=policy_meta.get("billing_variant"),
        user_override_chain=list(policy_meta.get("user_override_chain", ["base"])),
        cost_override_chain=list(policy_meta.get("cost_override_chain", ["base"])),
        quantities=quantities,
        user_amount=str(billing.amount) if billing is not None else None,
        cost_amount=str(billing.cost_amount) if billing is not None else None,
    )


def recompute_billing_from_snapshot(
    snapshot: Mapping[str, Any] | None,
) -> RecomputedBillingAmounts:
    if not snapshot:
        return RecomputedBillingAmounts(
            user_amount=None,
            cost_amount=None,
            interpretation=TEXT_BILLING_SNAPSHOT_STRATEGY_LEGACY_FLAT,
        )
    parsed = TextBillingSnapshotSchema.model_validate(snapshot)
    scalar = Decimal(parsed.strategy_scalar)
    user = _sum_axes(
        parsed.user_effective_prices,
        parsed.quantities,
        scalar,
        user_side=True,
    )
    cost = _sum_axes(
        parsed.cost_effective_prices,
        parsed.quantities,
        Decimal("1"),
        user_side=False,
    )
    return RecomputedBillingAmounts(user, cost, parsed.strategy)


def merge_usage_extra_config(
    existing: Mapping[str, Any] | None,
    *,
    snapshot_key: str,
    snapshot: Mapping[str, Any],
) -> dict[str, Any]:
    merged = dict(existing or {})
    prior_snapshot = merged.get(snapshot_key)
    if isinstance(prior_snapshot, Mapping):
        merged[snapshot_key] = {**dict(prior_snapshot), **dict(snapshot)}
    else:
        merged[snapshot_key] = dict(snapshot)
    return merged


def _snapshot_strategy(policy, billing) -> str:
    if billing is None:
        return TEXT_BILLING_SNAPSHOT_STRATEGY_UNPRICED
    if policy is not None and policy.policy_present:
        return TEXT_BILLING_SNAPSHOT_STRATEGY_POLICY
    return TEXT_BILLING_SNAPSHOT_STRATEGY_LEGACY_FLAT


def _user_prices(source: Mapping[str, Any]) -> dict[str, str | None]:
    raw = dict(source.get("effective_prices", {}))
    aliases = {"reasoning": "thoughts"}
    return {
        axis: _optional_string(raw.get(aliases.get(axis, axis)))
        for axis in TEXT_BILLING_SNAPSHOT_USER_AXES
    }


def _cost_prices(source: Mapping[str, Any]) -> dict[str, str | None]:
    breakdown = dict(source.get("cost", {}).get("breakdown", {}))
    keys = {
        "input": "input_tokens",
        "output": "output_tokens",
        "reasoning": "reasoning_tokens",
        "cache_creation": "cache_creation_input_tokens",
        "cache_read": "cache_read_input_tokens",
        "total": "total_tokens",
    }
    return {
        axis: _optional_string(breakdown.get(keys[axis], {}).get("price_per_million_tokens"))
        for axis in TEXT_BILLING_SNAPSHOT_COST_AXES
    }


def _sum_axes(prices, quantities, scalar: Decimal, *, user_side: bool) -> Decimal | None:
    configured = False
    total = _ZERO
    quantity_keys = {
        "input": "billable_input_tokens",
        "output": "billable_output_tokens",
        "reasoning": "reasoning_tokens",
        "cache_creation": "cache_creation_input_tokens",
        "cache_read": "cache_read_input_tokens",
        "total": "total_tokens",
        "cache_storage": "cache_storage_token_hours",
    }
    for axis, raw_price in prices.items():
        if raw_price is None:
            continue
        configured = True
        quantity = Decimal(quantities.get(quantity_keys[axis], "0"))
        total += Decimal(raw_price) * quantity * scalar / _PER_MILLION
    if not configured and not user_side:
        return None
    return total


def _optional_string(value: Any) -> str | None:
    return None if value is None else str(value)


def _validated_decimal(
    raw: str,
    *,
    non_negative: bool,
    price_precision: bool = False,
) -> Decimal:
    value = Decimal(raw)
    if not value.is_finite() or (non_negative and value < _ZERO):
        raise ValueError("snapshot decimal must be finite and non-negative")
    if price_precision:
        sign, digits, exponent = value.as_tuple()
        del sign
        fractional = max(-exponent, 0)
        integral = max(len(digits) + exponent, 0)
        if fractional > 8 or integral + fractional > 20:
            raise ValueError("snapshot price exceeds NUMERIC(20,8) precision")
    return value


__all__ = [
    "RecomputedBillingAmounts",
    "TextBillingSnapshot",
    "TextBillingSnapshotSchema",
    "build_text_billing_snapshot",
    "merge_usage_extra_config",
    "recompute_billing_from_snapshot",
]
