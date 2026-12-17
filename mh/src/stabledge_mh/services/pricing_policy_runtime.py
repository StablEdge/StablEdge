"""Pure runtime resolution and context estimation for LLM pricing policies."""

from __future__ import annotations

import json
from dataclasses import dataclass, fields, replace
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from math import ceil
from typing import Any, Mapping, Protocol
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from stabledge_mh.config.pricing_policy_constants import (
    CONTEXT_ESTIMATE_CHARS_PER_TOKEN,
    CONTEXT_ESTIMATE_SAFETY_MARGIN_TOKENS,
    PRICING_POLICY_DEFAULT_STATUS,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.pricing_policy import (
    ContextPricingTier,
    PriceOverrides,
    PricingPolicy,
)
from stabledge_mh.services.pricing_policy_validation import validate_pricing_policy
from stabledge_mh.services.pricing_policy_validation_context import (
    PricingPolicyValidationContext,
)
from stabledge_mh.services.pricing_policy_window import is_pricing_policy_active_at


class ContextTokenEstimator(Protocol):
    def estimate(self, payload: Mapping[str, Any]) -> int: ...


class JsonContextTokenEstimator:
    """Conservative injectable estimator for normalized request structures."""

    def estimate(self, payload: Mapping[str, Any]) -> int:
        serialized = json.dumps(
            payload,
            ensure_ascii=False,
            separators=(",", ":"),
            default=str,
        )
        return ceil(len(serialized) / CONTEXT_ESTIMATE_CHARS_PER_TOKEN)


@dataclass(slots=True, frozen=True)
class PricingPolicyResolution:
    policy_present: bool
    policy_timezone: str
    billing_at_utc: datetime
    local_at: datetime
    policy_revision: int
    band_id: str | None
    requested_context_tier_id: str | None
    context_tier_id: str | None
    max_context_tokens: int | None
    estimated_context_tokens: int | None
    band_user_prices: PriceOverrides | None
    band_cost_prices: PriceOverrides | None
    tier_user_prices: PriceOverrides | None
    tier_cost_prices: PriceOverrides | None
    user_prices: PriceOverrides
    cost_prices: PriceOverrides
    context_tiers: tuple[ContextPricingTier, ...] = ()


@dataclass(slots=True, frozen=True)
class PricingBandTransition:
    at_utc: datetime
    local_at: datetime
    band_id: str | None


def resolve_pricing_policy(
    policy: PricingPolicy | None,
    *,
    billing_at_utc: datetime,
    requested_context_tier_id: str | None = None,
    context_payload: Mapping[str, Any] | None = None,
    estimator: ContextTokenEstimator | None = None,
    validation_context: PricingPolicyValidationContext | None = None,
) -> PricingPolicyResolution:
    """Resolve both optional dimensions once at the request lock time."""

    if requested_context_tier_id is not None:
        raise ValidationException(
            "context_tier_id is selected automatically and cannot be provided",
            code=ErrorCodeEnum.PRICING_POLICY_INVALID,
            status_code=400,
        )
    at_utc = billing_at_utc.astimezone(timezone.utc)
    if policy is None:
        return _empty_resolution(at_utc)

    runtime_policy = replace(
        policy,
        bands=policy.bands if policy.peak_valley_enabled else (),
        context_tiers=policy.context_tiers if policy.context_tiers_enabled else (),
    )
    validate_pricing_policy(runtime_policy, validation_context)
    if not is_pricing_policy_active_at(runtime_policy, at_utc):
        return _empty_resolution(at_utc)
    try:
        local_at = at_utc.astimezone(ZoneInfo(runtime_policy.timezone))
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValidationException(
            "pricing policy timezone is invalid",
            code=ErrorCodeEnum.PRICING_POLICY_INVALID,
            status_code=500,
        ) from exc
    band = select_time_band(runtime_policy, local_at)
    estimated = _guard_context(
        (validation_context.model_max_context_tokens if validation_context is not None else None),
        context_payload,
        estimator,
    )
    return PricingPolicyResolution(
        billing_at_utc=at_utc,
        policy_present=True,
        policy_timezone=runtime_policy.timezone,
        local_at=local_at,
        policy_revision=runtime_policy.revision,
        band_id=band.band_id if band is not None else None,
        requested_context_tier_id=None,
        context_tier_id=None,
        max_context_tokens=None,
        estimated_context_tokens=estimated,
        band_user_prices=band.user_prices if band is not None else None,
        band_cost_prices=band.cost_prices if band is not None else None,
        tier_user_prices=None,
        tier_cost_prices=None,
        user_prices=band.user_prices if band is not None else PriceOverrides(),
        cost_prices=band.cost_prices if band is not None else PriceOverrides(),
        context_tiers=runtime_policy.context_tiers,
    )


def merge_price_overrides(
    lower_precedence: PriceOverrides | None,
    higher_precedence: PriceOverrides | None,
) -> PriceOverrides:
    lower = lower_precedence or PriceOverrides()
    higher = higher_precedence or PriceOverrides()
    return PriceOverrides(
        **{
            item.name: (
                getattr(higher, item.name)
                if getattr(higher, item.name) is not None
                else getattr(lower, item.name)
            )
            for item in fields(PriceOverrides)
        }
    )


def resolve_context_gradient(
    resolution: PricingPolicyResolution,
    *,
    input_context_tokens: Decimal,
) -> PricingPolicyResolution:
    """Select one whole-request price band from locked policy data.

    ``input_context_tokens`` is the *actual* input context the upstream
    reported (``threshold_basis = input_context_tokens``): tier limits are
    entered and validated in actual tokens, so ``tokens_multiplier`` must
    not move the cut points. Context beyond every tier uses the last tier.
    """

    if not resolution.context_tiers:
        return resolution
    ordered = sorted(
        resolution.context_tiers,
        key=lambda item: (item.max_context_tokens, item.sort_order),
    )
    tier = next(
        (item for item in ordered if input_context_tokens <= Decimal(item.max_context_tokens)),
        ordered[-1],
    )
    return replace(
        resolution,
        context_tier_id=tier.tier_id,
        max_context_tokens=tier.max_context_tokens,
        tier_user_prices=tier.user_prices,
        tier_cost_prices=tier.cost_prices,
        user_prices=merge_price_overrides(
            tier.user_prices,
            resolution.band_user_prices,
        ),
        cost_prices=merge_price_overrides(
            tier.cost_prices,
            resolution.band_cost_prices,
        ),
    )


def select_time_band(policy: PricingPolicy, local_at: datetime):
    """Select the active half-open time band for one policy-local instant."""
    if not (policy.peak_valley_enabled and policy.status == PRICING_POLICY_DEFAULT_STATUS):
        return None
    fallback = None
    for band in policy.bands:
        if band.is_fallback:
            fallback = band
            continue
        if any(
            window.weekday_mask & (1 << local_at.weekday())
            and window.local_start <= local_at.time() < window.local_end
            for window in band.windows
        ):
            return band
    return fallback


def find_next_band_transition(
    policy: PricingPolicy,
    *,
    after_utc: datetime,
) -> PricingBandTransition | None:
    """Return the next instant whose selected band differs.

    Candidate wall-clock boundaries and timezone offset transitions are
    evaluated through :func:`select_time_band`; this keeps public projection
    and request billing on one selection algorithm, including DST folds/gaps.
    """

    if not policy.peak_valley_enabled or policy.status != PRICING_POLICY_DEFAULT_STATUS:
        return None
    zone = ZoneInfo(policy.timezone)
    start = after_utc.astimezone(timezone.utc)
    end = start + timedelta(days=8)
    candidates = _window_boundary_candidates(policy, zone, start, end)
    candidates.update(_offset_transition_candidates(zone, start, end))
    for candidate in sorted(candidates):
        if candidate <= start:
            continue
        before = select_time_band(policy, (candidate - timedelta(microseconds=1)).astimezone(zone))
        after = select_time_band(policy, candidate.astimezone(zone))
        before_id = before.band_id if before is not None else None
        after_id = after.band_id if after is not None else None
        if before_id != after_id:
            return PricingBandTransition(
                at_utc=candidate,
                local_at=candidate.astimezone(zone),
                band_id=after_id,
            )
    return None


def _window_boundary_candidates(
    policy: PricingPolicy,
    zone: ZoneInfo,
    start: datetime,
    end: datetime,
) -> set[datetime]:
    candidates: set[datetime] = set()
    first_date = start.astimezone(zone).date()
    for day_offset in range(9):
        local_date = first_date + timedelta(days=day_offset)
        weekday_bit = 1 << local_date.weekday()
        for band in policy.bands:
            for window in band.windows:
                if not window.weekday_mask & weekday_bit:
                    continue
                for boundary in (window.local_start, window.local_end):
                    naive = datetime.combine(local_date, boundary)
                    for fold in (0, 1):
                        local_at = naive.replace(tzinfo=zone, fold=fold)
                        at_utc = local_at.astimezone(timezone.utc)
                        roundtrip = at_utc.astimezone(zone)
                        if (
                            roundtrip.replace(tzinfo=None) == naive
                            and roundtrip.fold == fold
                            and start < at_utc <= end
                        ):
                            candidates.add(at_utc)
    return candidates


def _offset_transition_candidates(
    zone: ZoneInfo,
    start: datetime,
    end: datetime,
) -> set[datetime]:
    candidates: set[datetime] = set()
    low = start
    low_offset = low.astimezone(zone).utcoffset()
    probe = start + timedelta(hours=6)
    while probe <= end:
        probe_offset = probe.astimezone(zone).utcoffset()
        if probe_offset != low_offset:
            left, right = low, probe
            while right - left > timedelta(seconds=1):
                middle = left + (right - left) / 2
                if middle.astimezone(zone).utcoffset() == low_offset:
                    left = middle
                else:
                    right = middle
            candidate = right.replace(microsecond=0)
            if candidate.astimezone(zone).utcoffset() == low_offset:
                candidate += timedelta(seconds=1)
            candidates.add(candidate)
        low, low_offset = probe, probe_offset
        probe += timedelta(hours=6)
    return candidates


def _guard_context(
    max_tokens: int | None,
    payload: Mapping[str, Any] | None,
    estimator: ContextTokenEstimator | None,
) -> int | None:
    """Estimate request size without enforcing the configured reference window.

    ``max_tokens`` is catalog metadata used for pricing, observability, and
    downstream trimming hints. It is not an authoritative admission limit:
    only the upstream provider may reject a request for exceeding its actual
    context window.
    """
    if max_tokens is None or payload is None:
        return None
    raw_estimate = (estimator or JsonContextTokenEstimator()).estimate(payload)
    return raw_estimate + CONTEXT_ESTIMATE_SAFETY_MARGIN_TOKENS


def _empty_resolution(at_utc: datetime) -> PricingPolicyResolution:
    return PricingPolicyResolution(
        billing_at_utc=at_utc,
        policy_present=False,
        policy_timezone="UTC",
        local_at=at_utc,
        policy_revision=0,
        band_id=None,
        requested_context_tier_id=None,
        context_tier_id=None,
        max_context_tokens=None,
        estimated_context_tokens=None,
        band_user_prices=None,
        band_cost_prices=None,
        tier_user_prices=None,
        tier_cost_prices=None,
        user_prices=PriceOverrides(),
        cost_prices=PriceOverrides(),
        context_tiers=(),
    )


__all__ = [
    "ContextTokenEstimator",
    "JsonContextTokenEstimator",
    "PricingPolicyResolution",
    "PricingBandTransition",
    "find_next_band_transition",
    "merge_price_overrides",
    "resolve_context_gradient",
    "resolve_pricing_policy",
    "select_time_band",
]
