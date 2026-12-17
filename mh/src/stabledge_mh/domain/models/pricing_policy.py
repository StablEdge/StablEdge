"""Domain values for the LLM pricing-policy aggregate."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, time
from decimal import Decimal

from stabledge_mh.config.pricing_policy_constants import (
    PRICING_POLICY_ABSENT_REVISION,
    PRICING_POLICY_DEFAULT_STATUS,
    PRICING_POLICY_DEFAULT_TIMEZONE,
)


@dataclass(slots=True, frozen=True)
class PriceOverrides:
    """Optional per-million-token overrides for all six usage axes."""

    input: Decimal | None = None
    output: Decimal | None = None
    reasoning: Decimal | None = None
    cache_creation: Decimal | None = None
    cache_read: Decimal | None = None
    total: Decimal | None = None


@dataclass(slots=True, frozen=True)
class PricingTimeWindow:
    weekday_mask: int
    local_start: time
    local_end: time


@dataclass(slots=True, frozen=True)
class PricingTimeBand:
    band_id: str
    display_name: str
    is_fallback: bool
    sort_order: int
    user_prices: PriceOverrides = field(default_factory=PriceOverrides)
    cost_prices: PriceOverrides = field(default_factory=PriceOverrides)
    windows: tuple[PricingTimeWindow, ...] = ()


@dataclass(slots=True, frozen=True)
class ContextPricingTier:
    tier_id: str
    display_name: str
    max_context_tokens: int
    is_default: bool
    sort_order: int
    user_prices: PriceOverrides = field(default_factory=PriceOverrides)
    cost_prices: PriceOverrides = field(default_factory=PriceOverrides)


@dataclass(slots=True, frozen=True)
class PricingPolicy:
    model_id: str
    model_config_uuid: str | None = None
    peak_valley_enabled: bool = False
    context_tiers_enabled: bool = False
    timezone: str = PRICING_POLICY_DEFAULT_TIMEZONE
    revision: int = PRICING_POLICY_ABSENT_REVISION
    status: str = PRICING_POLICY_DEFAULT_STATUS
    effective_from_utc: datetime | None = None
    effective_to_utc: datetime | None = None
    bands: tuple[PricingTimeBand, ...] = ()
    context_tiers: tuple[ContextPricingTier, ...] = ()
    creator: str | None = None
    modifier: str | None = None
    gmt_create: datetime | None = None
    gmt_modified: datetime | None = None


@dataclass(slots=True, frozen=True)
class PricingPreviewUsage:
    input: int = 0
    output: int = 0
    reasoning: int = 0
    cache_creation: int = 0
    cache_read: int = 0
    total: int = 0


@dataclass(slots=True, frozen=True)
class PricingPreviewLine:
    axis: str
    tokens: int
    user_unit_price: Decimal | None
    cost_unit_price: Decimal | None
    user_amount: Decimal
    cost_amount: Decimal


@dataclass(slots=True, frozen=True)
class PricingPolicyPreview:
    model_id: str
    revision: int
    evaluated_at_utc: datetime
    local_time: datetime
    band_id: str | None
    context_tier_id: str | None
    band_user_prices: PriceOverrides | None
    band_cost_prices: PriceOverrides | None
    tier_user_prices: PriceOverrides | None
    tier_cost_prices: PriceOverrides | None
    effective_user_prices: PriceOverrides
    effective_cost_prices: PriceOverrides
    user_amount: Decimal
    cost_amount: Decimal
    details: tuple[PricingPreviewLine, ...]
