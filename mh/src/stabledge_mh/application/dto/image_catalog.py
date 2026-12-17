"""Application DTOs for the configured-image-model catalog surface.

These DTOs back the ``GET /v1/image/models`` endpoint output. The
router maps them into the Pydantic
:class:`app.api.schemas.response.ConfiguredImageModelsResponse` shape.

The pricing summary DTO is intentionally shared with the capability
surface (:mod:`app.application.dto.image_capability`) so the
``ImagePricingCalculator``-published rate sheet exposes one DTO type
across all public read surfaces, ruling out per-surface drift in what
"pricing summary" means.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from stabledge_mh.application.dto.image_capability import ImageCapabilityPricingSummaryDTO


@dataclass(frozen=True)
class ImageCatalogModelDTO:
    """One configured image model option for ``/v1/image/models``.

    Field naming intentionally tracks the application domain rather
    than the wire shape: the router renames ``model_id`` ->
    ``model`` (the field name FastAPI clients see) when projecting
    to :class:`ConfiguredImageModelOptionResponse`. Keeping the DTO
    in domain-naming insulates the application service from future
    wire-format renames.

    :ivar model_id: YAML registry slug (client-facing identifier used
        when calling ``/v1/image/generations`` / ``/v1/image/edits``).
    :ivar provider: provider value (``volcengine`` / ``azure_openai``
        / ...).
    :ivar provider_model_name: provider-side model id.
    :ivar configured_endpoints: sorted endpoint kinds the configured
        SQL row group can serve.
    :ivar uuid: anchor row UUID from ``multimedia_models``.
    :ivar pricing_id: catalog row's ``pricing_id`` (forwarded for
        operator inspection; the API exposes it on the response).
    :ivar display_name: operator-curated label (``catalog.display_name``).
    :ivar description: operator-curated description.
    :ivar default_params: YAML or SQL ``default_params`` (copied so
        consumers cannot mutate the source).
    :ivar size_constraints: YAML or SQL ``size_constraints`` (raw,
        copied).
    :ivar constraints: YAML or SQL ``constraints`` (raw, copied).
    :ivar pricing: shared
        :class:`ImageCapabilityPricingSummaryDTO`; ``None`` semantics
        match :func:`build_pricing_summary_dto`.
    """

    model_id: str
    provider: str
    provider_model_name: str
    configured_endpoints: tuple[str, ...]
    uuid: str | None
    pricing_id: int | None
    display_name: str | None
    description: str | None
    default_params: dict[str, Any]
    size_constraints: dict[str, Any] | None
    constraints: dict[str, Any] | None
    pricing: ImageCapabilityPricingSummaryDTO | None


@dataclass(frozen=True)
class ImageCatalogProviderGroupDTO:
    """Provider aggregate emitted in the ``providers`` field of
    ``/v1/image/models``. ``models`` is sorted alphabetically to keep
    the wire response deterministic."""

    provider: str
    models: tuple[str, ...]


@dataclass(frozen=True)
class ImageCatalogListDTO:
    """Top-level list payload for ``/v1/image/models``."""

    models: tuple[ImageCatalogModelDTO, ...]
    providers: tuple[ImageCatalogProviderGroupDTO, ...]


__all__ = [
    "ImageCatalogModelDTO",
    "ImageCatalogProviderGroupDTO",
    "ImageCatalogListDTO",
]
