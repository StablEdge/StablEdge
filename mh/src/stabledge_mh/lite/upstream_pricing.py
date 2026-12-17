"""Prices a provider's model list carries itself.

Some model lists put each model's price next to its id. The preset says where
(``model_list.price_keys``): the path of the price object in a list item, its
unit and currency, and which keys hold the input / output / cache-read prices.
Discovery hands the value on unchanged (``upstream_pricing.value``, for
troubleshooting) plus a version in the core's own shape
(``upstream_pricing.normalized``: decimal strings per million tokens), so no
client needs vendor knowledge. Code here follows the declared unit only; it
never names a vendor and never converts currencies.
"""

from __future__ import annotations

import copy
import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any

from stabledge_mh.lite.capability_fields import Warn, resolve, split_path

UNIT_PER_TOKEN = "per_token"
UNIT_PER_THOUSAND = "per_thousand"
UNIT_PER_MILLION = "per_million"
# Multiplier that turns a price in the unit into a price per million tokens.
UNIT_TO_PER_MILLION: dict[str, Decimal] = {
    UNIT_PER_TOKEN: Decimal(1_000_000),
    UNIT_PER_THOUSAND: Decimal(1_000),
    UNIT_PER_MILLION: Decimal(1),
}

PRICE_INPUT = "input"
PRICE_OUTPUT = "output"
PRICE_CACHE_READ = "cache_read"
_REQUIRED_PRICES: tuple[str, ...] = (PRICE_INPUT, PRICE_OUTPUT)
_OPTIONAL_PRICES: tuple[str, ...] = (PRICE_CACHE_READ,)
_PRICE_NAMES: frozenset[str] = frozenset(_REQUIRED_PRICES + _OPTIONAL_PRICES)

_PRICE_KEYS_KEYS = frozenset({"path", "unit", "currency", "fields"})
_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")


@dataclass(frozen=True, slots=True)
class PriceKeys:
    """``model_list.price_keys`` of a preset connection.

    :ivar path: dotted path of the price object inside one list item.
    :ivar fields: price name (``input`` / ``output`` / ``cache_read``) ->
        dotted path inside that object.
    """

    path: str
    unit: str
    currency: str
    fields: tuple[tuple[str, str], ...]


@dataclass(frozen=True, slots=True)
class NormalizedPrice:
    """Prices per million tokens as decimal strings (``models[].pricing`` shape)."""

    currency: str
    input: str
    output: str
    cache_read: str | None = None

    def to_dict(self) -> dict[str, str]:
        item = {"currency": self.currency, "input": self.input, "output": self.output}
        if self.cache_read is not None:
            item["cache_read"] = self.cache_read
        return item


@dataclass(frozen=True, slots=True)
class UpstreamPricing:
    """What the list said (``value``, unchanged) and its normalized form, if any."""

    source_key: str
    value: Any
    normalized: NormalizedPrice | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "source_key": self.source_key,
            "value": copy.deepcopy(self.value),
            "normalized": None if self.normalized is None else self.normalized.to_dict(),
        }


def _dotted(value: Any) -> bool:
    return (
        isinstance(value, str)
        and not any(mark in value for mark in "*?[")
        and split_path(value) is not None
    )


def parse_price_keys(value: Any, path: str, warn: Warn) -> PriceKeys | None:
    """A bad declaration is ignored with a warning (the list itself still works)."""
    if value is None:
        return None
    if not isinstance(value, dict):
        warn(path, "must be a mapping {path, unit, currency, fields}; ignored", "type")
        return None
    for key in value:
        if key not in _PRICE_KEYS_KEYS:
            warn(f"{path}/{key}", f"unknown field '{key}' ignored", "unknown")
    price_path = value.get("path")
    if not _dotted(price_path):
        warn(f"{path}/path", "must be a dotted path, no wildcards; ignored", "format")
        return None
    unit = value.get("unit")
    if unit not in UNIT_TO_PER_MILLION:
        warn(f"{path}/unit", f"must be one of {sorted(UNIT_TO_PER_MILLION)}; ignored", "enum")
        return None
    currency = value.get("currency")
    if not isinstance(currency, str) or _CURRENCY_RE.match(currency) is None:
        warn(f"{path}/currency", "must be an ISO 4217 code such as USD; ignored", "format")
        return None
    raw_fields = value.get("fields")
    if not isinstance(raw_fields, dict):
        warn(f"{path}/fields", "must be a mapping of price name to path; ignored", "type")
        return None
    fields: list[tuple[str, str]] = []
    for name, field_path in raw_fields.items():
        if name not in _PRICE_NAMES:
            warn(f"{path}/fields/{name}", f"unknown price '{name}' ignored", "unknown")
            continue
        if not _dotted(field_path):
            warn(f"{path}/fields/{name}", "must be a dotted path; ignored", "format")
            return None
        fields.append((str(name), str(field_path)))
    given = {name for name, _ in fields}
    missing = [name for name in _REQUIRED_PRICES if name not in given]
    if missing:
        warn(f"{path}/fields", f"{missing} required; ignored", "required")
        return None
    return PriceKeys(path=price_path, unit=str(unit), currency=currency, fields=tuple(fields))


def _found(payload: Any, path: str) -> Any:
    segments = split_path(path)
    return None if segments is None else next(resolve(payload, segments), None)


def per_million(value: Any, unit: str) -> str | None:
    """One price in the unit as a decimal string per million tokens.

    ``None`` when the value is not a single non-negative number (tiers given
    as objects or lists, ``-1`` for "varies", text, booleans).
    """
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return None
    try:
        number = Decimal(str(value).strip())
    except InvalidOperation:
        return None
    if not number.is_finite() or number < 0:
        return None
    scaled = (number * UNIT_TO_PER_MILLION[unit]).normalize()
    return format(scaled, "f")


def normalize_prices(price: Any, keys: PriceKeys) -> NormalizedPrice | None:
    """Input and output both convertible, or ``None``; cache read is optional."""
    converted: dict[str, str | None] = {}
    for name, field_path in keys.fields:
        converted[name] = per_million(_found(price, field_path), keys.unit)
    input_price = converted.get(PRICE_INPUT)
    output_price = converted.get(PRICE_OUTPUT)
    if input_price is None or output_price is None:
        return None
    return NormalizedPrice(
        currency=keys.currency,
        input=input_price,
        output=output_price,
        cache_read=converted.get(PRICE_CACHE_READ),
    )


def upstream_pricing_of(item: Any, keys: PriceKeys | None) -> UpstreamPricing | None:
    """``None`` when the preset declares no prices or the item carries none."""
    if keys is None:
        return None
    price = _found(item, keys.path)
    if price is None:
        return None
    return UpstreamPricing(
        source_key=keys.path,
        value=copy.deepcopy(price),
        normalized=normalize_prices(price, keys),
    )


__all__ = [
    "PRICE_CACHE_READ",
    "PRICE_INPUT",
    "PRICE_OUTPUT",
    "UNIT_PER_MILLION",
    "UNIT_PER_THOUSAND",
    "UNIT_PER_TOKEN",
    "UNIT_TO_PER_MILLION",
    "NormalizedPrice",
    "PriceKeys",
    "UpstreamPricing",
    "normalize_prices",
    "parse_price_keys",
    "per_million",
    "upstream_pricing_of",
]
