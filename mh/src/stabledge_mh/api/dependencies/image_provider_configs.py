"""Declarative image-provider config table for the composition root.

Historically :mod:`app.api.dependencies` registered each image
provider in a hand-written ``if`` / ``elif`` block. Every new provider
copy-pasted the same five sections (timeout, max_retries, default
params lookup, quality_levels lookup, adapter construction), and a
forgotten branch in any one of them was a silent regression.

This module collapses the per-provider boilerplate into a single
``ImageProviderConfig`` dataclass + a ``IMAGE_PROVIDER_CONFIGS`` tuple
that the composition root iterates over. Provider-specific differences
(which YAML constraints a given adapter consumes, which settings field
supplies the timeout, whether the adapter uses ``max_retries``) live
inside the per-provider ``adapter_factory`` closure, NOT a branch on
``ProviderEnum``.

This file intentionally does not import :mod:`fastapi` or any
repository: it is a pure configuration table consumed by the
composition root after settings + YAML have been resolved.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable

from stabledge_mh.config.constants import IMAGE_CONSTRAINT_QUALITY_LEVELS_KEY
from stabledge_mh.config.distribution import (
    DISTRIBUTIONS_ALL,
)
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.providers.base import BaseImageGenerationAdapter
from stabledge_mh.providers.image.azure_openai.client_factory import AzureOpenAIClientFactory
from stabledge_mh.providers.image.azure_openai.image_generation_adapter import (
    AzureOpenAIImageGenerationAdapter,
)
from stabledge_mh.providers.image.vertex_ai.client_factory import VertexAIClientFactory
from stabledge_mh.providers.image.vertex_ai.image_generation_adapter import (
    VertexAIImageGenerationAdapter,
)
from stabledge_mh.providers.image.volcengine.client_factory import VolcengineClientFactory
from stabledge_mh.providers.image.volcengine.image_generation_adapter import (
    VolcengineImageGenerationAdapter,
)


# YAML default-params key whose value is the model's preferred
# ``WIDTHxHEIGHT`` when the caller sends ``size="auto"``. The shared
# canonicalizer reads it via :data:`_INJECTED_DEFAULT_SIZE_KEY`; the
# composition root copies the value across so adapters never reach
# back into ``default_params`` for the size default.
_DEFAULT_PARAMS_SIZE_KEY = "size"

# Key under which the composition root injects the YAML
# ``default_params.size`` into the per-provider ``size_constraints``
# mapping. Mirrors the contract documented in
# :mod:`app.services.image_size_canonicalizer` (the canonicalizer pops
# this key before re-validating the default against the remaining
# constraints).
_INJECTED_DEFAULT_SIZE_KEY = "default_size"


@dataclass(frozen=True)
class ImageProviderYamlIndexes:
    """Per-provider YAML-derived index dicts.

    Each adapter consumes a subset of these. Keys are
    ``provider_model_name`` strings, values are the resolved per-model
    metadata (or ``None`` when the YAML entry omits the field).
    Adapters use ``.get(provider_model)`` lookups so missing entries
    return ``None`` and the adapter falls back to its built-in
    defaults.

    ``size_constraints`` is shared by Azure / Vertex because their
    ``provider_model`` namespaces do not collide today and both
    consume the same shape (Azure: forward-validate ``WIDTHxHEIGHT``;
    Vertex: reverse-map back to a tier short code). A provider that
    shares vendor model ids with Azure (e.g. ``gpt-image-2``) keeps a
    dedicated index so the two entries cannot overwrite each other in
    the shared dict.
    """

    size_constraints: dict[str, dict | None]
    azure_default_params: dict[str, dict | None]
    azure_quality_levels: dict[str, list[str] | None]
    vertex_default_params: dict[str, dict | None]
    volcengine_default_params: dict[str, dict | None]


def _quality_levels_from_entry(entry: Any) -> list[str] | None:
    """Resolve ``constraints.quality_levels`` from a YAML entry.

    Returns ``None`` when the field is missing / non-list / empty, so
    the adapter's ``§5.3`` quality decision table falls back to its
    "always drop quality" branch instead of forwarding an empty list.
    """
    constraints = entry.constraints or {}
    levels = constraints.get(IMAGE_CONSTRAINT_QUALITY_LEVELS_KEY)
    if isinstance(levels, list) and levels:
        return [str(level) for level in levels]
    return None


def _default_params_dict(entry: Any) -> dict | None:
    """Return ``entry.default_params`` as a fresh dict (or ``None``)."""
    return dict(entry.default_params) if entry.default_params else None


def _size_constraints_with_default(entry: Any) -> dict | None:
    """Project ``entry.size_constraints`` with the YAML default size folded in.

    Adapters that consume the shared canonicalizer
    (:mod:`app.services.image_size_canonicalizer`) need the
    ``default_size`` key alongside the raw YAML constraints so a
    caller-side ``size="auto"`` resolves into the model's preferred
    ``WIDTHxHEIGHT``. The helper returns ``None`` when neither input
    contributes any key, so adapters fall back to their no-constraint
    path instead of receiving an empty dict that would mask a real
    YAML omission.
    """
    merged: dict = dict(entry.size_constraints) if entry.size_constraints else {}
    default_params = entry.default_params or {}
    default_size = default_params.get(_DEFAULT_PARAMS_SIZE_KEY)
    if isinstance(default_size, str) and default_size:
        merged[_INJECTED_DEFAULT_SIZE_KEY] = default_size
    return merged or None


def build_image_provider_yaml_indexes(yaml_entries) -> ImageProviderYamlIndexes:
    """Project ``yaml_entries`` into the per-provider index dicts.

    Walks the YAML catalog once and groups entries by provider. The
    composition root used to inline four parallel loops; collapsing
    them here keeps the iteration shape provider-agnostic and makes
    "what does provider X consume from YAML" answerable in one place.
    """
    size_constraints: dict[str, dict | None] = {}
    azure_default_params: dict[str, dict | None] = {}
    azure_quality_levels: dict[str, list[str] | None] = {}
    vertex_default_params: dict[str, dict | None] = {}
    volcengine_default_params: dict[str, dict | None] = {}

    for entry in yaml_entries:
        if entry.provider == ProviderEnum.AZURE_OPENAI:
            size_constraints[entry.provider_model] = _size_constraints_with_default(entry)
            azure_default_params[entry.provider_model] = _default_params_dict(entry)
            azure_quality_levels[entry.provider_model] = _quality_levels_from_entry(entry)
        elif entry.provider == ProviderEnum.VERTEX_AI:
            vertex_default_params[entry.provider_model] = _default_params_dict(entry)
            # Vertex builder reads ``preset_sizes_by_tier`` to reverse-map
            # a posted ``WIDTHxHEIGHT`` back to the parent tier short
            # code accepted by ``ImageConfig.image_size``. The shared
            # ``size_constraints`` index is keyed by ``provider_model``
            # so Azure / Vertex never collide on the same key.
            size_constraints[entry.provider_model] = (
                dict(entry.size_constraints) if entry.size_constraints else None
            )
        elif entry.provider == ProviderEnum.VOLCENGINE:
            volcengine_default_params[entry.provider_model] = _default_params_dict(entry)

    return ImageProviderYamlIndexes(
        size_constraints=size_constraints,
        azure_default_params=azure_default_params,
        azure_quality_levels=azure_quality_levels,
        vertex_default_params=vertex_default_params,
        volcengine_default_params=volcengine_default_params,
    )


# An ``adapter_factory`` returns the configured adapter for a given
# settings snapshot + YAML index. Keeping the signature uniform across
# providers is what allows the composition root to iterate over
# :data:`IMAGE_PROVIDER_CONFIGS` without provider-specific branches.
AdapterFactory = Callable[
    [Any, ImageProviderYamlIndexes],
    BaseImageGenerationAdapter,
]


@dataclass(frozen=True)
class ImageProviderConfig:
    """Declarative registration record for one image provider.

    :ivar provider: enum value used as the registry key.
    :ivar adapter_factory: closure that builds the configured adapter.
        Pulls timeout / max_retries from the supplied
        ``Settings`` snapshot and resolves YAML-derived defaults via
        the supplied :class:`ImageProviderYamlIndexes`.
    :ivar supports_generation: every currently registered adapter
        dispatches on :class:`RouteCapabilityEnum` internally and
        accepts ``IMAGE_GENERATION``. Locked here so the composition
        root has a single source of truth for capability advertisement.
    :ivar supports_edit: ditto for ``IMAGE_EDIT``.
    :ivar distributions: distributions (``MH_DISTRIBUTION``) that
        register this provider; outside them the adapter is never built.
    """

    provider: ProviderEnum
    adapter_factory: AdapterFactory
    supports_generation: bool
    supports_edit: bool
    distributions: frozenset[str] = DISTRIBUTIONS_ALL


def _build_azure_adapter(settings, indexes: ImageProviderYamlIndexes):
    return AzureOpenAIImageGenerationAdapter(
        client_factory=AzureOpenAIClientFactory(
            default_timeout_seconds=(settings.azure_openai_image_request_timeout_seconds),
        ),
        max_retries=settings.image_provider_max_retries,
        size_constraints_provider=indexes.size_constraints.get,
        default_params_provider=indexes.azure_default_params.get,
        quality_levels_provider=indexes.azure_quality_levels.get,
    )


def _build_vertex_adapter(settings, indexes: ImageProviderYamlIndexes):
    return VertexAIImageGenerationAdapter(
        client_factory=VertexAIClientFactory(
            default_timeout_seconds=(settings.vertex_ai_image_request_timeout_seconds),
        ),
        default_params_provider=indexes.vertex_default_params.get,
        # Shared ``size_constraints`` index is populated for both
        # Azure and Vertex; Vertex consumes ``preset_sizes_by_tier``
        # to reverse-map ``WxH`` back to the SDK short code.
        size_constraints_provider=indexes.size_constraints.get,
    )


def _build_volcengine_adapter(settings, indexes: ImageProviderYamlIndexes):
    return VolcengineImageGenerationAdapter(
        client_factory=VolcengineClientFactory(
            default_timeout_seconds=settings.image_request_timeout_seconds,
        ),
        max_retries=settings.image_provider_max_retries,
        default_params_provider=indexes.volcengine_default_params.get,
    )




# Adding a new image provider means:
#   1. add the provider to :class:`ProviderEnum`,
#   2. add an adapter + client_factory under
#      ``app/providers/image/<name>/``,
#   3. append a ``ImageProviderConfig`` entry below.
# The composition root in :mod:`app.api.dependencies` iterates over
# this tuple and needs no further edits.
IMAGE_PROVIDER_CONFIGS: tuple[ImageProviderConfig, ...] = (
    ImageProviderConfig(
        provider=ProviderEnum.AZURE_OPENAI,
        adapter_factory=_build_azure_adapter,
        supports_generation=True,
        supports_edit=True,
    ),
    ImageProviderConfig(
        provider=ProviderEnum.VERTEX_AI,
        adapter_factory=_build_vertex_adapter,
        supports_generation=True,
        supports_edit=True,
    ),
    ImageProviderConfig(
        provider=ProviderEnum.VOLCENGINE,
        adapter_factory=_build_volcengine_adapter,
        supports_generation=True,
        supports_edit=True,
    ),
)


# Mock-mode providers that the composition root should register the
# shared :class:`MockImageGenerationAdapter` against. Locked here so
# the mock target set lives next to the real configs rather than
# inside the composition root function body.
MOCK_TARGET_PROVIDERS: tuple[ProviderEnum, ...] = (
    ProviderEnum.OPENAI,
    ProviderEnum.VOLCENGINE,
    ProviderEnum.AZURE_OPENAI,
    ProviderEnum.VERTEX_AI,
)


__all__ = [
    "IMAGE_PROVIDER_CONFIGS",
    "ImageProviderConfig",
    "ImageProviderYamlIndexes",
    "MOCK_TARGET_PROVIDERS",
    "build_image_provider_yaml_indexes",
]
