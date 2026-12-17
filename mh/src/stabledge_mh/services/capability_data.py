"""Model capability data: loader, validation and lookups.

The facts live in ``app/config/data/model_capabilities.yaml`` (see the header
of that file for its sections and matching rules). This module only parses,
validates and answers lookups; it names no provider and no model.

The file ships with the code, so a fault in it is a code fault: the loader
raises :class:`CapabilityDataError` and a unit test loads the real file.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Any, Final, Literal, cast, get_args

import yaml

from stabledge_mh.domain.enums.provider_enum import ProviderEnum

CacheMode = Literal[
    "anthropic_breakpoint",
    "automatic_prefix",
    "prefix_with_affinity",
    "provider_auto",
    "observe_only",
]
CACHE_MODES: Final[tuple[str, ...]] = get_args(CacheMode)
# The only mode whose requests carry a cache duration (``cache_control.ttl``).
CACHE_MODE_WITH_TTL: Final[str] = "anthropic_breakpoint"
# Literals a request may send; same set as ``CacheControl.ttl``.
PROMPT_CACHE_TTL_VALUES: Final[tuple[str, ...]] = ("5m", "1h")

# What MH sends upstream when a caller turns thinking off (coverage table 1.2):
#   full           a real "off" parameter;
#   between_tools  ``thinking.type=between_tools`` (thinks between tool calls;
#                  not a full off);
#   switch         only what the declared ``thinking_switch`` writes, so off
#                  works only when that switch has an ``off`` value;
#   none           nothing, the upstream keeps its own default.
ThinkingOff = Literal["full", "between_tools", "switch", "none"]
THINKING_OFF_VALUES: Final[tuple[str, ...]] = get_args(ThinkingOff)
THINKING_OFF_BETWEEN_TOOLS: Final[str] = "between_tools"
# A provider type without any offering rule: MH is not known to send an off.
_THINKING_OFF_UNKNOWN: Final[ThinkingOff] = "none"

CAPABILITY_DATA_VERSION: Final[int] = 1
CAPABILITY_DATA_PATH: Final[Path] = (
    Path(__file__).resolve().parent.parent / "config" / "data" / "model_capabilities.yaml"
)
# Same rule as ``model_vendor.vendor_id`` (migration 134).
_BRAND_ID_RE: Final[re.Pattern[str]] = re.compile(r"^[a-z0-9][a-z0-9-]{1,31}$")

_TOP_KEYS: Final[frozenset[str]] = frozenset({"version", "normalize", "families", "offerings"})
_NORMALIZE_KEYS: Final[frozenset[str]] = frozenset({"pattern", "replace"})
_BRAND_KEYS: Final[frozenset[str]] = frozenset({"id", "name"})
_SOURCE_KEYS: Final[frozenset[str]] = frozenset({"source_url", "verified_at"})
_FAMILY_KEYS: Final[frozenset[str]] = frozenset({"id_pattern", "brand"}) | _SOURCE_KEYS
_OFFERING_REQUIRED: Final[frozenset[str]] = (
    frozenset(
        {"provider", "cache_mode", "prompt_cache_ttls", "prompt_cache_ttl_default", "thinking_off"}
    )
    | _SOURCE_KEYS
)
_OFFERING_KEYS: Final[frozenset[str]] = _OFFERING_REQUIRED | {"id_pattern"}


class CapabilityDataError(ValueError):
    """The capability data file breaks its own rules."""


@dataclass(frozen=True, slots=True)
class Brand:
    """Model family brand: stable lower-case ``id`` plus the display ``name``."""

    id: str
    name: str


@dataclass(frozen=True, slots=True)
class DataSource:
    """Where an entry comes from; ``None`` values mean "not re-checked"."""

    source_url: str | None
    verified_at: date | None


@dataclass(frozen=True, slots=True)
class NormalizeRule:
    pattern: re.Pattern[str]
    replace: str


@dataclass(frozen=True, slots=True)
class FamilyRule:
    id_pattern: re.Pattern[str]
    brand: Brand
    source: DataSource


@dataclass(frozen=True, slots=True)
class CacheOffering:
    """Prompt-cache behaviour of one site for the matched models."""

    cache_mode: CacheMode
    prompt_cache_ttls: tuple[str, ...]
    prompt_cache_ttl_default: str | None


@dataclass(frozen=True, slots=True)
class OfferingRule:
    provider: str
    id_pattern: re.Pattern[str] | None
    cache: CacheOffering
    thinking_off: ThinkingOff
    source: DataSource


@dataclass(frozen=True, slots=True)
class CapabilityData:
    normalize: tuple[NormalizeRule, ...]
    families: tuple[FamilyRule, ...]
    offerings: tuple[OfferingRule, ...]

    def family_key(self, provider_model_name: str) -> str:
        """Lower-case ``provider_model_name`` and apply the normalize rules in order."""
        key = provider_model_name.strip().lower()
        for rule in self.normalize:
            key = rule.pattern.sub(rule.replace, key)
        return key

    def brand_for(self, provider_model_name: str | None) -> Brand | None:
        if not provider_model_name:
            return None
        key = self.family_key(provider_model_name)
        for family in self.families:
            if family.id_pattern.search(key):
                return family.brand
        return None

    def cache_offering_for(
        self,
        provider: str,
        provider_model_name: str | None = None,
    ) -> CacheOffering | None:
        """First offering of ``provider`` matching the model.

        Without a model name only provider-wide rules (no ``id_pattern``)
        can match. ``None`` when the provider has no rule at all.
        """
        rule = self._offering_rule_for(provider, provider_model_name)
        return rule.cache if rule is not None else None

    def thinking_off_for(self, provider: str, provider_model_name: str | None) -> ThinkingOff:
        """What MH sends when thinking is turned off; ``none`` without a rule."""
        rule = self._offering_rule_for(provider, provider_model_name)
        return rule.thinking_off if rule is not None else _THINKING_OFF_UNKNOWN

    def _offering_rule_for(
        self,
        provider: str,
        provider_model_name: str | None,
    ) -> OfferingRule | None:
        key = self.family_key(provider_model_name) if provider_model_name else None
        for rule in self.offerings:
            if rule.provider != provider:
                continue
            if rule.id_pattern is None:
                return rule
            if key is not None and rule.id_pattern.search(key):
                return rule
        return None


def parse_capability_data(document: object) -> CapabilityData:
    """Validate a loaded YAML document and build :class:`CapabilityData`."""
    top = _mapping(document, "document", required=_TOP_KEYS, allowed=_TOP_KEYS)
    if top["version"] != CAPABILITY_DATA_VERSION:
        raise CapabilityDataError(f"version must be {CAPABILITY_DATA_VERSION}")
    normalize = tuple(
        _normalize_rule(item, f"normalize[{index}]")
        for index, item in enumerate(_sequence(top["normalize"], "normalize"))
    )
    families = tuple(
        _family_rule(item, f"families[{index}]")
        for index, item in enumerate(_sequence(top["families"], "families"))
    )
    offerings = tuple(
        _offering_rule(item, f"offerings[{index}]")
        for index, item in enumerate(_sequence(top["offerings"], "offerings"))
    )
    _reject_duplicate_brand_ids(families)
    _reject_unreachable_offerings(offerings)
    return CapabilityData(normalize=normalize, families=families, offerings=offerings)


def read_capability_data(path: Path) -> CapabilityData:
    try:
        document = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        raise CapabilityDataError(f"cannot read {path.name}: {exc}") from exc
    return parse_capability_data(document)


@lru_cache(maxsize=1)
def load_capability_data() -> CapabilityData:
    """The packaged capability data, read once per process."""
    return read_capability_data(CAPABILITY_DATA_PATH)


def brand_for_model(provider_model_name: str | None) -> Brand | None:
    """Brand of the model family, ``None`` when no family rule matches."""
    return load_capability_data().brand_for(provider_model_name)


def thinking_off_for_model(provider: str, provider_model_name: str | None) -> ThinkingOff:
    """What MH sends upstream when thinking of this model is turned off."""
    return load_capability_data().thinking_off_for(provider, provider_model_name)


def mh_can_turn_thinking_off(
    provider: str,
    provider_model_name: str | None,
    *,
    switch_has_off: bool,
) -> bool:
    """Whether a caller's "thinking off" really reaches the upstream as an off.

    ``switch_has_off``: the model's declared ``thinking_switch`` has an
    ``off`` value (only read for ``switch`` sites).
    """
    off = thinking_off_for_model(provider, provider_model_name)
    return off == "full" or (off == "switch" and switch_has_off)


def _normalize_rule(raw: object, where: str) -> NormalizeRule:
    item = _mapping(raw, where, required=_NORMALIZE_KEYS, allowed=_NORMALIZE_KEYS)
    replace = item["replace"]
    if not isinstance(replace, str):
        raise CapabilityDataError(f"{where}.replace must be a string")
    return NormalizeRule(pattern=_pattern(item["pattern"], f"{where}.pattern"), replace=replace)


def _family_rule(raw: object, where: str) -> FamilyRule:
    item = _mapping(raw, where, required=_FAMILY_KEYS, allowed=_FAMILY_KEYS)
    brand_raw = _mapping(item["brand"], f"{where}.brand", required=_BRAND_KEYS, allowed=_BRAND_KEYS)
    brand_id = brand_raw["id"]
    brand_name = brand_raw["name"]
    if not isinstance(brand_id, str) or not _BRAND_ID_RE.fullmatch(brand_id):
        raise CapabilityDataError(f"{where}.brand.id must match {_BRAND_ID_RE.pattern}")
    if not isinstance(brand_name, str) or not brand_name.strip():
        raise CapabilityDataError(f"{where}.brand.name must be a non-empty string")
    return FamilyRule(
        id_pattern=_pattern(item["id_pattern"], f"{where}.id_pattern"),
        brand=Brand(id=brand_id, name=brand_name.strip()),
        source=_source(item, where),
    )


def _offering_rule(raw: object, where: str) -> OfferingRule:
    item = _mapping(raw, where, required=_OFFERING_REQUIRED, allowed=_OFFERING_KEYS)
    provider = item["provider"]
    if provider not in {member.value for member in ProviderEnum}:
        raise CapabilityDataError(f"{where}.provider {provider!r} is not an MH provider type")
    id_pattern = (
        _pattern(item["id_pattern"], f"{where}.id_pattern") if "id_pattern" in item else None
    )
    thinking_off = item["thinking_off"]
    if thinking_off not in THINKING_OFF_VALUES:
        raise CapabilityDataError(f"{where}.thinking_off must be one of {THINKING_OFF_VALUES}")
    return OfferingRule(
        provider=str(provider),
        id_pattern=id_pattern,
        cache=_cache_offering(item, where),
        thinking_off=cast(ThinkingOff, thinking_off),
        source=_source(item, where),
    )


def _cache_offering(item: dict[str, Any], where: str) -> CacheOffering:
    mode = item["cache_mode"]
    if mode not in CACHE_MODES:
        raise CapabilityDataError(f"{where}.cache_mode must be one of {CACHE_MODES}")
    ttls_raw = _sequence(item["prompt_cache_ttls"], f"{where}.prompt_cache_ttls")
    ttls = tuple(ttls_raw)
    if any(ttl not in PROMPT_CACHE_TTL_VALUES for ttl in ttls) or len(set(ttls)) != len(ttls):
        raise CapabilityDataError(
            f"{where}.prompt_cache_ttls must hold distinct values of {PROMPT_CACHE_TTL_VALUES}"
        )
    if ttls and mode != CACHE_MODE_WITH_TTL:
        raise CapabilityDataError(
            f"{where}.prompt_cache_ttls must be empty unless cache_mode is {CACHE_MODE_WITH_TTL}"
        )
    default = item["prompt_cache_ttl_default"]
    if ttls and default not in ttls:
        raise CapabilityDataError(f"{where}.prompt_cache_ttl_default must be one of the ttls")
    if not ttls and default is not None:
        raise CapabilityDataError(f"{where}.prompt_cache_ttl_default must be null without ttls")
    return CacheOffering(
        cache_mode=cast(CacheMode, mode),
        prompt_cache_ttls=cast(tuple[str, ...], ttls),
        prompt_cache_ttl_default=cast(str | None, default),
    )


def _source(item: dict[str, Any], where: str) -> DataSource:
    url = item["source_url"]
    if url is not None and (not isinstance(url, str) or not url.startswith("https://")):
        raise CapabilityDataError(f"{where}.source_url must be an https URL or null")
    verified = item["verified_at"]
    if isinstance(verified, str):
        try:
            verified = date.fromisoformat(verified)
        except ValueError as exc:
            raise CapabilityDataError(f"{where}.verified_at must be a date or null") from exc
    if verified is not None and not isinstance(verified, date):
        raise CapabilityDataError(f"{where}.verified_at must be a date or null")
    return DataSource(source_url=url, verified_at=verified)


def _reject_duplicate_brand_ids(families: tuple[FamilyRule, ...]) -> None:
    seen: set[str] = set()
    for family in families:
        if family.brand.id in seen:
            raise CapabilityDataError(f"brand id {family.brand.id!r} appears twice")
        seen.add(family.brand.id)


def _reject_unreachable_offerings(offerings: tuple[OfferingRule, ...]) -> None:
    """A provider-wide rule hides every later rule of the same provider."""
    wide: set[str] = set()
    for index, rule in enumerate(offerings):
        if rule.provider in wide:
            raise CapabilityDataError(
                f"offerings[{index}] can never match: an earlier rule covers"
                f" every model of {rule.provider!r}"
            )
        if rule.id_pattern is None:
            wide.add(rule.provider)


def _mapping(
    raw: object,
    where: str,
    *,
    required: frozenset[str],
    allowed: frozenset[str],
) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise CapabilityDataError(f"{where} must be a mapping")
    missing = required - raw.keys()
    if missing:
        raise CapabilityDataError(f"{where} is missing {sorted(missing)}")
    unknown = raw.keys() - allowed
    if unknown:
        raise CapabilityDataError(f"{where} has unknown keys {sorted(map(str, unknown))}")
    return cast(dict[str, Any], raw)


def _sequence(raw: object, where: str) -> list[Any]:
    if not isinstance(raw, list):
        raise CapabilityDataError(f"{where} must be a list")
    return raw


def _pattern(raw: object, where: str) -> re.Pattern[str]:
    if not isinstance(raw, str) or not raw:
        raise CapabilityDataError(f"{where} must be a non-empty regular expression")
    try:
        return re.compile(raw)
    except re.error as exc:
        raise CapabilityDataError(f"{where} is not a valid regular expression: {exc}") from exc


__all__ = [
    "CACHE_MODES",
    "CACHE_MODE_WITH_TTL",
    "CAPABILITY_DATA_PATH",
    "PROMPT_CACHE_TTL_VALUES",
    "THINKING_OFF_BETWEEN_TOOLS",
    "THINKING_OFF_VALUES",
    "Brand",
    "CacheMode",
    "CacheOffering",
    "CapabilityData",
    "CapabilityDataError",
    "DataSource",
    "FamilyRule",
    "NormalizeRule",
    "OfferingRule",
    "ThinkingOff",
    "brand_for_model",
    "load_capability_data",
    "mh_can_turn_thinking_off",
    "parse_capability_data",
    "read_capability_data",
    "thinking_off_for_model",
]
