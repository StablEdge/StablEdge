"""Response schemas for the public image capability API.

The three GET surfaces under ``/v1/image/capability*`` expose what a
model can do (capabilities, default params, size constraints) plus a
minimal user-side pricing summary, so that agents and integrators can
pick a model without reading the per-provider YAML sidecars or
issuing extra SQL administration calls. The shapes here intentionally
omit credential / endpoint / OSS fields — those stay in the admin
surfaces.

Boundary with sibling endpoints:

* ``/v1/image/capability`` is the lightweight list (one item per model).
  Agents call it first to pick a model.
* ``/v1/image/capability/all`` is the full detail batch. Useful for
  configuration sync / debugging, **not** for agent in-flight calls
  because the payload is large.
* ``/v1/image/capability/detail/{model}`` is the single-model deep view.
* ``/v1/image/models`` (sibling) is the runtime selection surface; it
  still returns ``capability_summary`` plus the same
  :class:`ImageCapabilityPricingResponse` block, but not the full
  ``default_params`` / ``size_constraints`` / ``constraints``
  payload that the capability endpoints expose.

``ImageCapabilityPricingResponse`` is intentionally defined in
``image.py`` (the response module that ``/v1/image/models`` already
ships) so both surfaces import one canonical class; re-exported here
for symmetry with the rest of the capability response shapes.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from stabledge_mh.api.schemas.response.image import (
    ImageCapabilityPricingResponse,
    ImageModelCapabilitySummary,
)


class ImageCapabilitySummaryItemResponse(BaseModel):
    """Lightweight capability list item.

    ``model_id`` is the **public display name** sourced from
    ``model_catalog.display_name`` (NOT the YAML ``model_id``
    slug). This is a deliberate boundary: the capability API is a
    public surface, so callers see the operator-curated name. The
    YAML slug is still required when calling ``/v1/image/generations``
    / ``/v1/image/edits``; agents should pair this list with a local
    lookup table or with ``/v1/image/models`` (which returns the
    canonical ``model`` slug alongside the same display name).
    """

    model_id: str = Field(
        description=(
            "Public display name (``model_catalog.display_name``). "
            "Used as the model identifier in the capability surface; "
            "the YAML slug is exposed via ``provider_model`` and via "
            "``/v1/image/models`` for actual API calls."
        )
    )
    provider: str
    provider_model: str
    capabilities: list[str] = Field(
        default_factory=list,
        description=(
            "Sorted list of route-level capabilities (``image_generation`` "
            "/ ``image_edit`` / ``image_vision``)."
        ),
    )
    capability_summary: ImageModelCapabilitySummary = Field(
        default_factory=ImageModelCapabilitySummary,
        description=(
            "Flattened size / quality / mode menu derived from the "
            "model YAML (same projection used by ``/v1/image/models``)."
        ),
    )
    pricing: ImageCapabilityPricingResponse | None = Field(
        default=None,
        description=(
            "User-side pricing summary. ``None`` when no SQL pricing "
            "row is bound through ``model_catalog.pricing_id``."
        ),
    )


class ImageCapabilityDetailResponse(BaseModel):
    """Single-model capability detail (close to the raw YAML shape)."""

    model_id: str = Field(description=("Public display name (``model_catalog.display_name``)."))
    provider: str
    provider_model: str
    domain: str = Field(description="Capability domain; always ``image`` on this surface.")
    capabilities: list[str] = Field(default_factory=list)
    default_params: dict[str, Any] = Field(default_factory=dict)
    size_constraints: dict[str, Any] | None = None
    constraints: dict[str, Any] | None = None
    capability_summary: ImageModelCapabilitySummary = Field(
        default_factory=ImageModelCapabilitySummary,
        description=(
            "Flattened size / quality / mode menu — same projection used by ``/v1/image/models``."
        ),
    )
    pricing: ImageCapabilityPricingResponse | None = None
    notes: str | None = Field(
        default=None,
        description=(
            "Verbatim YAML ``notes`` block: free-form multi-line text "
            "carrying prompt contracts, mode semantics and group-output "
            "behaviour that the structured ``constraints`` block cannot "
            "express. ``None`` when the model YAML omits ``notes``. The "
            "lightweight ``/v1/image/capability`` list omits this field "
            "by design to keep that payload small; only the detail "
            "endpoints (``/v1/image/capability/all`` and "
            "``/v1/image/capability/detail/{model}``) expose it."
        ),
    )


class ImageCapabilityListResponse(BaseModel):
    """Envelope for the lightweight capability list."""

    models: list[ImageCapabilitySummaryItemResponse] = Field(default_factory=list)


class ImageCapabilityDetailListResponse(BaseModel):
    """Envelope for the full-detail capability batch."""

    models: list[ImageCapabilityDetailResponse] = Field(default_factory=list)


__all__ = [
    "ImageCapabilityPricingResponse",
    "ImageCapabilitySummaryItemResponse",
    "ImageCapabilityDetailResponse",
    "ImageCapabilityListResponse",
    "ImageCapabilityDetailListResponse",
]
