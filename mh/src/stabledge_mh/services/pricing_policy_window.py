"""Pure effective-window checks shared by pricing-policy consumers."""

from datetime import datetime, timezone

from stabledge_mh.config.pricing_policy_constants import PRICING_POLICY_DEFAULT_STATUS
from stabledge_mh.domain.models.pricing_policy import PricingPolicy


def is_pricing_policy_active_at(
    policy: PricingPolicy,
    at_utc: datetime,
) -> bool:
    if policy.status != PRICING_POLICY_DEFAULT_STATUS:
        return False
    instant = at_utc.astimezone(timezone.utc)
    return (policy.effective_from_utc is None or instant >= policy.effective_from_utc) and (
        policy.effective_to_utc is None or instant < policy.effective_to_utc
    )


__all__ = ["is_pricing_policy_active_at"]
