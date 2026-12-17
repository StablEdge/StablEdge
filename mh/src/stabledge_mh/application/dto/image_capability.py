"""Application DTOs for the public image capability surface.

These dataclasses are the application service's output shape for the
``/v1/image/capability*`` surfaces and the pricing summary block reused
by ``/v1/image/models``. Each DTO is intentionally Pydantic-free so the
application service can be unit-tested without the API stack and so the
read-path layer can evolve its public schema (Pydantic) independently
of the internal application contract.

Pricing units in this layer are kept as ``Decimal`` major currency
units (matching the ``pricing`` table column). String projection happens in
the router DTO -> response mapping so the published API contract stays
the single source of truth for what the wire surface exposes.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any


@dataclass(frozen=True)
class ImageCapabilityPricingSummaryDTO:
    """Pricing summary surfaced alongside capability / catalog rows.

    Surfaced on:

    * ``GET /v1/image/capability`` -- ``pricing`` block on each list item.
    * ``GET /v1/image/capability/all`` -- same, on each detail item.
    * ``GET /v1/image/capability/detail/{model}`` -- top-level
      ``pricing``.
    * ``GET /v1/image/models`` -- ``pricing`` block on each configured
      model option (so the runtime and capability surfaces stay in
      lockstep on what "published rate" means).

    ``None`` semantics are codified in
    :func:`build_pricing_summary_dto`: ``None`` is returned when the
    bound pricing row is missing, retired, or outside its effective
    window. Callers MUST treat ``None`` as "no published rate" rather
    than as "billed at zero".

    :ivar price_per_image: per-image base price in major currency units. The
        Pydantic projection converts to a string-encoded decimal so
        cross-language clients do not lose precision.
    :ivar currency: ISO currency code (``CNY`` / ``USD`` / ...).
    :ivar dimension_multipliers: verbatim ``pricing.dimension_multipliers``
        JSON, copied so DTO consumers cannot mutate the source row.
    :ivar pricing_mode: ``per_image`` / ``per_token`` (dual-track image
        pricing). The token price fields, ``fallback_price_per_image``
        and ``tokens_multiplier`` are only populated for ``per_token``
        rows; ``None`` on them keeps the column's own NULL semantics
        (image input / cached -> text input price, thoughts -> not
        billed, text output -> output price, fallback -> not billed,
        multiplier -> 1).
    """

    price_per_image: Decimal | None
    currency: str | None
    dimension_multipliers: dict[str, Any] = field(default_factory=dict)
    pricing_mode: str | None = None
    price_per_million_input_tokens: Decimal | None = None
    price_per_million_image_input_tokens: Decimal | None = None
    price_per_million_cache_read_input_tokens: Decimal | None = None
    price_per_million_output_tokens: Decimal | None = None
    price_per_million_thoughts_tokens: Decimal | None = None
    fallback_price_per_image: Decimal | None = None
    tokens_multiplier: Decimal | None = None
    price_per_million_text_output_tokens: Decimal | None = None


@dataclass(frozen=True)
class ImageCapabilitySummaryDTO:
    """Lightweight capability list item DTO.

    ``model_id`` is the **public display name** sourced from
    ``model_catalog.display_name``; the YAML slug is exposed
    via ``provider_model``. The router maps this DTO into
    :class:`app.api.schemas.response.ImageCapabilitySummaryItemResponse`
    after running the ``capability_summary`` projection on the raw
    YAML constraints carried below.

    The raw YAML ``size_constraints`` / ``constraints`` are preserved
    so the router can run the existing
    ``ImageModelCapabilitySummary.from_constraints`` projection in one
    place. Keeping the projection on the API side avoids duplicating
    the algorithm in the application layer.
    """

    model_id: str
    provider: str
    provider_model: str
    capabilities: tuple[str, ...]
    size_constraints: dict[str, Any] | None
    constraints: dict[str, Any] | None
    pricing: ImageCapabilityPricingSummaryDTO | None


@dataclass(frozen=True)
class ImageCapabilityDetailDTO:
    """Full-detail capability DTO.

    Mirrors :class:`ImageCapabilitySummaryDTO` plus the raw YAML
    ``default_params`` block surfaced on the ``/v1/image/capability/all``
    and ``/v1/image/capability/detail/{model}`` endpoints.

    ``notes`` is the verbatim free-form YAML ``notes`` block. It carries
    prompt contracts / mode semantics / group-output behaviour that the
    structured ``constraints`` block cannot express. Surfacing it on the
    detail endpoints lets internal agents read the contract without
    opening the YAML file; the lightweight list endpoint deliberately
    omits it (see ``ImageCapabilitySummaryDTO``) to keep that payload
    small.
    """

    model_id: str
    provider: str
    provider_model: str
    domain: str
    capabilities: tuple[str, ...]
    default_params: dict[str, Any]
    size_constraints: dict[str, Any] | None
    constraints: dict[str, Any] | None
    pricing: ImageCapabilityPricingSummaryDTO | None
    notes: str | None = None


__all__ = [
    "ImageCapabilityPricingSummaryDTO",
    "ImageCapabilitySummaryDTO",
    "ImageCapabilityDetailDTO",
]
