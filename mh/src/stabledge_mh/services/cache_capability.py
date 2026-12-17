"""Prompt-cache capability of a model.

Which cache mode a site and model use, and which durations a caller may pick,
is data (``app/config/data/model_capabilities.yaml``, read through
:mod:`app.services.capability_data`). This module keeps only the protocol
meaning of each mode: which request fields it accepts and how the upstream
counts cached input. Nothing here names a provider or a model.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field, replace
from typing import Any, Final, Mapping

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.services.capability_data import CacheMode, CacheOffering, load_capability_data


@dataclass(frozen=True, slots=True)
class CacheCapabilitySpec:
    cache_mode: CacheMode
    supports_top_level_cache_control: bool
    supports_block_cache_control: bool
    supports_prompt_cache_key: bool
    input_tokens_include_cache: bool
    # Durations a caller may pick (``cache_control.ttl`` literals); empty means
    # the caller cannot pick one. ``prompt_cache_ttl_default`` is one of them,
    # or ``None`` when the tuple is empty.
    prompt_cache_ttls: tuple[str, ...] = field(default=())
    prompt_cache_ttl_default: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


_BREAKPOINT = CacheCapabilitySpec(
    cache_mode="anthropic_breakpoint",
    supports_top_level_cache_control=True,
    supports_block_cache_control=True,
    supports_prompt_cache_key=False,
    input_tokens_include_cache=False,
)
_AUTOMATIC_PREFIX = CacheCapabilitySpec(
    cache_mode="automatic_prefix",
    supports_top_level_cache_control=False,
    supports_block_cache_control=False,
    supports_prompt_cache_key=False,
    input_tokens_include_cache=True,
)
_OBSERVE_ONLY = CacheCapabilitySpec(
    cache_mode="observe_only",
    supports_top_level_cache_control=False,
    supports_block_cache_control=False,
    supports_prompt_cache_key=False,
    input_tokens_include_cache=False,
)
# Protocol meaning of each mode.
_MODE_SPECS: Final[dict[str, CacheCapabilitySpec]] = {
    "anthropic_breakpoint": _BREAKPOINT,
    "automatic_prefix": _AUTOMATIC_PREFIX,
    "prefix_with_affinity": replace(
        _AUTOMATIC_PREFIX,
        cache_mode="prefix_with_affinity",
        supports_prompt_cache_key=True,
    ),
    "provider_auto": replace(_AUTOMATIC_PREFIX, cache_mode="provider_auto"),
    "observe_only": _OBSERVE_ONLY,
}
# Fields a validated per-model override may replace.
_OVERRIDABLE_FIELDS: Final[tuple[str, ...]] = (
    "cache_mode",
    "supports_top_level_cache_control",
    "supports_block_cache_control",
    "supports_prompt_cache_key",
    "input_tokens_include_cache",
)


def _spec_for(offering: CacheOffering | None) -> CacheCapabilitySpec:
    if offering is None:
        return _OBSERVE_ONLY
    return replace(
        _MODE_SPECS[offering.cache_mode],
        prompt_cache_ttls=offering.prompt_cache_ttls,
        prompt_cache_ttl_default=offering.prompt_cache_ttl_default,
    )


def _with_override(
    spec: CacheCapabilitySpec,
    override: Mapping[str, Any] | None,
) -> CacheCapabilitySpec:
    if not override:
        return spec
    values = spec.to_dict()
    for key in _OVERRIDABLE_FIELDS:
        if key in override:
            values[key] = override[key]
    return CacheCapabilitySpec(**values)


def resolve_cache_capability(
    provider: ProviderEnum,
    override: Mapping[str, Any] | None = None,
) -> CacheCapabilitySpec:
    """Provider-wide cache capability, with an optional validated override."""

    offering = load_capability_data().cache_offering_for(provider.value)
    return _with_override(_spec_for(offering), override)


def resolve_model_cache_capability(
    provider: ProviderEnum,
    provider_model_name: str,
    override: Mapping[str, Any] | None = None,
) -> CacheCapabilitySpec:
    """Cache capability of one model; model rules in the data may narrow the provider's."""

    if override:
        return resolve_cache_capability(provider, override)
    offering = load_capability_data().cache_offering_for(provider.value, provider_model_name)
    return _spec_for(offering)


def cache_capability_for_value(provider: str) -> CacheCapabilitySpec:
    return _spec_for(load_capability_data().cache_offering_for(provider))


def cache_capability_for_model(
    provider: str,
    provider_model_name: str,
) -> CacheCapabilitySpec:
    return _spec_for(load_capability_data().cache_offering_for(provider, provider_model_name))


__all__ = [
    "CacheCapabilitySpec",
    "CacheMode",
    "cache_capability_for_model",
    "cache_capability_for_value",
    "resolve_cache_capability",
    "resolve_model_cache_capability",
]
