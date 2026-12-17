"""Price one Lite text call from the model's own ``pricing``.

MH is the only place that bills Me's usage; Me reads ``amount`` / ``currency``
/ ``pricing_status`` / ``band_id`` / ``time_band_id`` from ``/v1/usage/*``.
Rows written before this module existed stay ``unpriced`` (no back-fill).

Rules (agreed with Me and the main conversation, 12-13):

* ``per_token`` only. No pricing, or no input / output price after the
  steps below: ``None`` and the row stays ``unpriced``, never 0. Failed
  attempts and estimated pre-first-content disconnects are not priced
  either (their numbers are not a real bill).
* Billable tokens: input without cache (taken off when the upstream's input
  already includes it), cache read, cache creation, output without
  reasoning, reasoning.
* Tier (``context_gradient``): context tokens = billable input + cache read +
  cache creation; the first band with ``context <= max_context_tokens``
  (``null`` = no upper limit), past every band the last one. A field the
  band leaves out falls back to the top-level field.
* Off-peak (``time_bands``): the band whose window covers the request start
  in the bands' zone. ``multiplier`` scales every price; absolute prices
  (single-tier models only) replace the fields they name.
* Fallbacks: cache read / creation without a price use the input price;
  reasoning without a thoughts price uses the output price.
* 1h cache writes: when the upstream splits the cache write, the
  1h part uses ``price_per_million_cache_creation_1h_input_tokens`` and the
  rest the cache-write price. Without the 1h price the whole write uses the
  cache-write price (warned). The snapshot's ``tokens.cache_creation`` stays
  the total; ``tokens.cache_creation_1h`` appears only when non-zero.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from stabledge_mh.application.services.stream_truncation import is_pre_first_content_disconnect
from stabledge_mh.application.services.text_usage_billing import (
    USAGE_EXTRA_KEY_OUTCOME,
    USAGE_OUTCOME_FAILED,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_model import LiteModelPricing
from stabledge_mh.lite.pricing_time_bands import TIME_BAND_MULTIPLIER_KEY, active_time_band
from stabledge_mh.services.text_pricing_calculator import llm_raw_usage_token_columns
from stabledge_mh.services.text_pricing_keys import USAGE_INPUT_INCLUDES_CACHE_KEY

logger = get_logger("model_hub.lite.billing")

PRICING_SOURCE_CONFIG = "config"
PRICE_SNAPSHOT_VERSION = 1
SNAPSHOT_BAND_ID = "band_id"
SNAPSHOT_TIME_BAND_ID = "time_band_id"

_PER_TOKEN = "per_token"
_PER_MILLION = Decimal(1_000_000)
_AMOUNT_QUANTUM = Decimal("0.0000000001")
_INPUT = "price_per_million_input_tokens"
_OUTPUT = "price_per_million_output_tokens"
_THOUGHTS = "price_per_million_thoughts_tokens"
_CACHE_CREATION = "price_per_million_cache_creation_input_tokens"
_CACHE_READ = "price_per_million_cache_read_input_tokens"
_CACHE_CREATION_1H = "price_per_million_cache_creation_1h_input_tokens"
_PRICE_FIELDS: tuple[str, ...] = (
    _INPUT,
    _OUTPUT,
    _THOUGHTS,
    _CACHE_CREATION,
    _CACHE_READ,
    _CACHE_CREATION_1H,
)
# Price used when a field is missing (followed until one is set).
_FALLBACK_PRICE: dict[str, str] = {
    _THOUGHTS: _OUTPUT,
    _CACHE_CREATION: _INPUT,
    _CACHE_READ: _INPUT,
    _CACHE_CREATION_1H: _CACHE_CREATION,
}
_CACHE_CREATION_1H_QUANTITY = "cache_creation_1h"
# (billed token quantity, price field)
_LINES: tuple[tuple[str, str], ...] = (
    ("input", _INPUT),
    ("output", _OUTPUT),
    ("reasoning", _THOUGHTS),
    ("cache_creation", _CACHE_CREATION),
    (_CACHE_CREATION_1H_QUANTITY, _CACHE_CREATION_1H),
    ("cache_read", _CACHE_READ),
)


@dataclass(frozen=True, slots=True)
class BillableTokens:
    input: int
    output: int
    reasoning: int
    cache_creation: int
    cache_read: int
    # Part of ``cache_creation`` written with the 1h duration.
    cache_creation_1h: int = 0

    @property
    def context(self) -> int:
        """Tokens that pick the tier: everything the upstream read for this call."""
        return self.input + self.cache_read + self.cache_creation

    @property
    def total(self) -> int:
        """Every token of the call counted once (``usage_record.total_tokens``, Me P-030)."""
        return self.context + self.output + self.reasoning

    @classmethod
    def from_usage(cls, usage: Mapping[str, Any]) -> BillableTokens:
        columns = llm_raw_usage_token_columns(usage)
        cache_creation = columns["cache_creation_input_tokens"]
        cache_read = columns["cache_read_input_tokens"]
        input_tokens = columns["input_tokens"]
        if usage.get(USAGE_INPUT_INCLUDES_CACHE_KEY):
            input_tokens = max(0, input_tokens - cache_creation - cache_read)
        reasoning = columns["reasoning_tokens"]
        return cls(
            input=input_tokens,
            output=max(0, columns["output_tokens"] - reasoning),
            reasoning=reasoning,
            cache_creation=cache_creation,
            cache_read=cache_read,
            cache_creation_1h=min(columns["cache_creation_1h_input_tokens"], cache_creation),
        )

    def quantities(self) -> dict[str, int]:
        """Snapshot token counts; ``cache_creation`` is the whole write."""
        quantities = {
            "input": self.input,
            "output": self.output,
            "reasoning": self.reasoning,
            "cache_creation": self.cache_creation,
            "cache_read": self.cache_read,
        }
        if self.cache_creation_1h:
            quantities[_CACHE_CREATION_1H_QUANTITY] = self.cache_creation_1h
        return quantities

    def billed_quantities(self, *, split_1h: bool) -> dict[str, int]:
        """Tokens per price line; the 1h part has its own line only when ``split_1h``."""
        one_hour = self.cache_creation_1h if split_1h else 0
        return {
            "input": self.input,
            "output": self.output,
            "reasoning": self.reasoning,
            "cache_creation": self.cache_creation - one_hour,
            _CACHE_CREATION_1H_QUANTITY: one_hour,
            "cache_read": self.cache_read,
        }


@dataclass(frozen=True, slots=True)
class LiteTextCharge:
    currency: str
    amount: Decimal
    band_id: str | None
    time_band_id: str | None
    snapshot: dict[str, Any]


def decimal_text(value: Decimal) -> str:
    """Plain decimal text without exponent or trailing zeros (``"0.0003"``, ``"12"``)."""
    text = format(value.normalize(), "f")
    return "0" if text in ("-0", "") else text


def price_text_usage(
    pricing: LiteModelPricing | None, usage: Mapping[str, Any], *, at: datetime
) -> LiteTextCharge | None:
    """The charge of one call, or ``None`` when it cannot be priced (row stays unpriced)."""
    if pricing is None or pricing.pricing_mode != _PER_TOKEN:
        return None
    tokens = BillableTokens.from_usage(usage)
    base = {name: value for name, value in pricing.prices.items() if name in _PRICE_FIELDS}
    band = _context_band(pricing.context_gradient, tokens.context)
    if band is not None:
        base.update(_prices_of(band))
    prices = dict(base)
    multiplier: Decimal | None = None
    off_peak = active_time_band(pricing.time_bands, at) if pricing.time_bands else None
    if off_peak is not None:
        multiplier = _decimal(off_peak.get(TIME_BAND_MULTIPLIER_KEY))
        if multiplier is not None:
            prices = {name: value * multiplier for name, value in base.items()}
        else:
            prices.update(_prices_of(off_peak))
    if prices.get(_INPUT) is None or prices.get(_OUTPUT) is None:
        return None
    quantities = tokens.quantities()
    split_1h = prices.get(_CACHE_CREATION_1H) is not None
    if tokens.cache_creation_1h and not split_1h:
        logger.warning(
            "lite 1h cache-write tokens priced at the cache-write price (no 1h price) tokens=%d",
            tokens.cache_creation_1h,
        )
    billed = tokens.billed_quantities(split_1h=split_1h)
    applied: dict[str, Decimal] = {}
    total = Decimal(0)
    for quantity, name in _LINES:
        if name == _CACHE_CREATION_1H and not billed[quantity]:
            continue  # no 1h line unless 1h tokens are billed at their own price
        price = _price_with_fallback(prices, name)
        if price is None:
            continue
        applied[name] = price
        total += price * billed[quantity] / _PER_MILLION
    amount = total.quantize(_AMOUNT_QUANTUM, rounding=ROUND_HALF_UP)
    band_id = _band_id(band)
    time_band_id = _band_id(off_peak)
    snapshot: dict[str, Any] = {
        "version": PRICE_SNAPSHOT_VERSION,
        "source": PRICING_SOURCE_CONFIG,
        "pricing_mode": _PER_TOKEN,
        "currency": pricing.currency,
        "billed_at": at.astimezone(timezone.utc).isoformat(),
        "context_tokens": tokens.context,
        SNAPSHOT_BAND_ID: band_id,
        SNAPSHOT_TIME_BAND_ID: time_band_id,
        "multiplier": decimal_text(multiplier) if multiplier is not None else None,
        "tokens": quantities,
        "prices": {name: decimal_text(price) for name, price in applied.items()},
    }
    return LiteTextCharge(
        currency=pricing.currency,
        amount=amount,
        band_id=band_id,
        time_band_id=time_band_id,
        snapshot=snapshot,
    )


def charge_for_record(
    pricing: LiteModelPricing | None,
    usage: Mapping[str, Any],
    *,
    extra_config: Mapping[str, Any] | None,
    at: datetime,
) -> LiteTextCharge | None:
    """:func:`price_text_usage` for a ledger row; never raises (a lost price keeps the row)."""
    if pricing is None:
        return None
    if extra_config and extra_config.get(USAGE_EXTRA_KEY_OUTCOME) == USAGE_OUTCOME_FAILED:
        return None
    if is_pre_first_content_disconnect(usage):
        return None
    try:
        return price_text_usage(pricing, usage, at=at)
    except Exception:  # noqa: BLE001 - the ledger row is written unpriced instead
        logger.exception("lite text pricing failed; row stays unpriced")
        return None


def _price_with_fallback(prices: Mapping[str, Decimal], name: str) -> Decimal | None:
    current: str | None = name
    while current is not None:
        price = prices.get(current)
        if price is not None:
            return price
        current = _FALLBACK_PRICE.get(current)
    return None


def _context_band(gradient: Mapping[str, Any] | None, context: int) -> Mapping[str, Any] | None:
    bands = [band for band in (gradient or {}).get("bands") or () if isinstance(band, Mapping)]
    for band in bands:
        limit = band.get("max_context_tokens")
        if limit is None or context <= int(limit):
            return band
    return bands[-1] if bands else None


def _prices_of(mapping: Mapping[str, Any]) -> dict[str, Decimal]:
    prices: dict[str, Decimal] = {}
    for name in _PRICE_FIELDS:
        value = _decimal(mapping.get(name))
        if value is not None:
            prices[name] = value
    return prices


def _decimal(value: Any) -> Decimal | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    return number if number.is_finite() else None


def _band_id(band: Mapping[str, Any] | None) -> str | None:
    if band is None:
        return None
    value = band.get("band_id")
    return str(value) if value is not None else None


__all__ = [
    "PRICE_SNAPSHOT_VERSION",
    "PRICING_SOURCE_CONFIG",
    "SNAPSHOT_BAND_ID",
    "SNAPSHOT_TIME_BAND_ID",
    "BillableTokens",
    "LiteTextCharge",
    "charge_for_record",
    "decimal_text",
    "price_text_usage",
]
