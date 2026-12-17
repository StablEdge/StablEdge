"""Pure projection of model ledgers into pricing-policy validation inputs."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from stabledge_mh.domain.models.pricing_policy import PriceOverrides
from stabledge_mh.repo.model_config_repository import ModelConfigRecord
from stabledge_mh.repo.pricing_repository import PricingRecord
from stabledge_mh.services.llm_cost_pricing import CostTokenPricing
from stabledge_mh.services.text_pricing_keys import (
    CACHE_CREATION_PRICE_KEY_ALIASES,
    CACHE_READ_PRICE_KEY_ALIASES,
    INPUT_PRICE_KEY_ALIASES,
    OUTPUT_PRICE_KEY_ALIASES,
    THOUGHTS_PRICE_KEY_ALIASES,
)
from stabledge_mh.services.text_pricing_rules import first_decimal


@dataclass(slots=True, frozen=True)
class PricingPolicyValidationContext:
    model_max_context_tokens: int | None
    base_user_prices: PriceOverrides
    base_cost_prices: PriceOverrides | None
    user_currency: str | None
    cost_currency: str | None
    cost_unit: str | None


def build_pricing_policy_validation_context(
    rule: PricingRecord,
    model: ModelConfigRecord,
) -> PricingPolicyValidationContext:
    return build_validation_context(
        rule,
        model_max_context_tokens=model.context_window_tokens,
        cost=model.cost_token_pricing,
    )


def build_validation_context(
    rule: PricingRecord,
    *,
    model_max_context_tokens: int | None,
    cost: CostTokenPricing | None,
) -> PricingPolicyValidationContext:
    extra = dict(rule.extra_config or {})
    return PricingPolicyValidationContext(
        model_max_context_tokens=model_max_context_tokens,
        base_user_prices=PriceOverrides(
            input=_column_or_extra(
                rule.price_per_million_input_tokens, extra, INPUT_PRICE_KEY_ALIASES
            ),
            output=_column_or_extra(
                rule.price_per_million_output_tokens, extra, OUTPUT_PRICE_KEY_ALIASES
            ),
            reasoning=_column_or_extra(
                rule.price_per_million_thoughts_tokens,
                extra,
                THOUGHTS_PRICE_KEY_ALIASES,
            ),
            cache_creation=_column_or_extra(
                rule.price_per_million_cache_creation_input_tokens,
                extra,
                CACHE_CREATION_PRICE_KEY_ALIASES,
            ),
            cache_read=_column_or_extra(
                rule.price_per_million_cache_read_input_tokens,
                extra,
                CACHE_READ_PRICE_KEY_ALIASES,
            ),
        ),
        base_cost_prices=(
            PriceOverrides(
                input=cost.input_tokens,
                output=cost.output_tokens,
                reasoning=cost.reasoning_tokens,
                cache_creation=cost.cache_creation_input_tokens,
                cache_read=cost.cache_read_input_tokens,
                total=cost.total_tokens,
            )
            if cost is not None
            else None
        ),
        user_currency=rule.currency,
        cost_currency=cost.currency if cost is not None else None,
        cost_unit=cost.unit if cost is not None else None,
    )


def _column_or_extra(
    column: Decimal | None,
    extra: dict,
    aliases: tuple[str, ...],
) -> Decimal | None:
    return Decimal(column) if column is not None else first_decimal(extra, aliases)


__all__ = [
    "PricingPolicyValidationContext",
    "build_pricing_policy_validation_context",
    "build_validation_context",
]
