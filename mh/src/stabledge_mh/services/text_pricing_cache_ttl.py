"""1h prompt-cache write axis for text pricing.

A cache write is reported as one total (``cache_creation_input_tokens``)
and, when the upstream splits it by duration, a 1h part. Billing prices
the two parts separately on both ledgers::

    (total - 1h) x cache-write price + 1h x 1h cache-write price

The 1h price is optional on both sides (sell: ``pricing`` column
``price_per_million_cache_creation_1h_input_tokens``; cost:
``cost_token_pricing.prices.cache_creation_1h_input_tokens``). When it is
missing the 1h part is priced at the cache-write price and a warning is
logged, so a missing price under-bills instead of failing the call. No
multiplier between the two prices is assumed in code.

Kept out of :mod:`app.services.text_pricing_calculator` for its file-size
budget.
"""

from __future__ import annotations

import logging
from decimal import Decimal
from typing import Any, Final, Mapping

from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.repo.pricing_repository import PricingRecord
from stabledge_mh.services.cache_usage import cache_creation_1h_from_payload
from stabledge_mh.services.text_pricing_keys import (
    EFFECTIVE_PRICE_KEY_CACHE_CREATION,
    EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H,
)

logger = logging.getLogger("model_hub.text_pricing_calculator")

# ``usage_numbers`` keys (calculator-internal quantities).
USAGE_NUMBER_CACHE_CREATION_TOTAL: Final[str] = "cache_creation_input_tokens"
USAGE_NUMBER_CACHE_CREATION_5M: Final[str] = "cache_creation_5m_input_tokens"
USAGE_NUMBER_CACHE_CREATION_1H: Final[str] = "cache_creation_1h_input_tokens"

_ZERO: Final[Decimal] = Decimal("0")
_CACHE_CREATION_PRICE_FIELD: Final[str] = "price_per_million_cache_creation_input_tokens"


def split_cache_creation(
    usage: Mapping[str, Any],
    cache_creation_total: Decimal,
) -> dict[str, Decimal]:
    """Return the 5m / 1h quantities of one call's cache write.

    The 1h part is clamped to the total; without an upstream split it is 0
    and the whole total stays on the 5m (cache-write) axis.
    """

    raw_one_hour = cache_creation_1h_from_payload(usage) or 0
    one_hour = min(cache_creation_total, Decimal(max(0, int(raw_one_hour))))
    return {
        USAGE_NUMBER_CACHE_CREATION_5M: cache_creation_total - one_hour,
        USAGE_NUMBER_CACHE_CREATION_1H: one_hour,
    }


def resolve_cache_creation_1h_price(
    effective_prices: Mapping[str, Decimal | None],
    *,
    quantity: Decimal,
    rule: PricingRecord,
    model_id: str,
) -> Decimal:
    """Sell-side 1h price for ``quantity`` tokens; falls back to the cache-write price.

    Raises the same ``ConfigurationException`` as any other missing axis
    when neither price is configured.
    """

    one_hour = effective_prices.get(EFFECTIVE_PRICE_KEY_CACHE_CREATION_1H)
    if one_hour is not None:
        return Decimal(one_hour)
    fallback = effective_prices.get(EFFECTIVE_PRICE_KEY_CACHE_CREATION)
    if fallback is None:
        logger.error(
            "text billing price_missing field=%s pricing_uuid=%s plan_code=%s model_id=%s "
            "quantity=%s axis=cache_creation_1h",
            _CACHE_CREATION_PRICE_FIELD,
            rule.uuid,
            rule.plan_code,
            model_id,
            quantity,
        )
        raise ConfigurationException(
            f"billing price field {_CACHE_CREATION_PRICE_FIELD!r} is missing "
            f"for model_id={model_id!r}"
        )
    logger.warning(
        "text billing cache_creation_1h price missing, using cache_creation price "
        "pricing_uuid=%s plan_code=%s model_id=%s quantity=%s",
        rule.uuid,
        rule.plan_code,
        model_id,
        quantity,
    )
    return Decimal(fallback)


def cost_cache_creation_1h_price(
    one_hour_price: Decimal | None,
    cache_creation_price: Decimal,
    *,
    quantity: Decimal,
) -> Decimal:
    """Cost-side 1h price; falls back to the cache-write cost price with a warning."""

    if one_hour_price is not None:
        return one_hour_price
    if quantity > _ZERO:
        logger.warning(
            "cost billing cache_creation_1h price missing, using cache_creation price quantity=%s",
            quantity,
        )
    return cache_creation_price


__all__ = [
    "USAGE_NUMBER_CACHE_CREATION_1H",
    "USAGE_NUMBER_CACHE_CREATION_5M",
    "USAGE_NUMBER_CACHE_CREATION_TOTAL",
    "cost_cache_creation_1h_price",
    "resolve_cache_creation_1h_price",
    "split_cache_creation",
]
