"""Public image capability API.

Three GET surfaces, all read-only and side-effect free:

* ``GET /v1/image/capability`` returns a lightweight list (one item per
  publicly exposed model). Agents call this first to pick a model
  without pulling the long-form YAML payload.
* ``GET /v1/image/capability/all`` returns the full detail batch for
  configuration sync / debugging. The payload is heavy; agents should
  prefer the lightweight list above.
* ``GET /v1/image/capability/detail/{model}`` returns one model's
  capability detail, supporting three identifier shapes:
  ``ImageModelConfig.model_id`` (YAML slug), ``provider_model``, or
  ``model_catalog.display_name``.

Boundary rules (capability surface is **public**):

* Only catalog rows whose ``status='active'`` AND ``display_name`` is
  non-empty are exposed. Models without an operator-curated display
  name are not surfaced; the detail route reports
  ``MODEL_NOT_FOUND`` (or ``VALIDATION_ERROR`` when the requested
  identifier is ambiguous) instead of silently returning a YAML row.
* Pricing summary is **optional**: the bound ``pricing_id`` may be
  missing or the row may be inactive. Callers must treat
  ``pricing=null`` as "no published rate" rather than an error.

The fan-in of registry + catalog + pricing lives in
:class:`ImageCapabilityApplicationService` (P1-1 read path service-
ification). This module only owns:

1. FastAPI route declarations.
2. Narrow DTO -> Pydantic response mapping.
3. Backward-compatible re-exports of the pure helpers
   (``catalog_index_key`` / ``build_public_catalog_index`` /
   ``load_pricing_index``) that ``/v1/image/models`` previously
   imported from here; they now live in the application service
   module so the router and the catalog service can share them.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends

from stabledge_mh.api.dependencies import get_image_capability_application_service
from stabledge_mh.api.schemas.response import (
    ImageCapabilityDetailListResponse,
    ImageCapabilityDetailResponse,
    ImageCapabilityListResponse,
    ImageCapabilitySummaryItemResponse,
    ImageModelCapabilitySummary,
)
from stabledge_mh.api.v1._image_capability_projection import pricing_summary_to_response
from stabledge_mh.application.dto.image_capability import (
    ImageCapabilityDetailDTO,
    ImageCapabilitySummaryDTO,
)
from stabledge_mh.application.services.image_capability_application_service import (
    CatalogIndexKey,
    ImageCapabilityApplicationService,
    build_public_catalog_index,
    catalog_index_key,
    load_pricing_index,
)
from stabledge_mh.config.constants import (
    IMAGE_CAPABILITY_ALL_ROUTE,
    IMAGE_CAPABILITY_DETAIL_ROUTE,
    IMAGE_CAPABILITY_ROUTE,
)

router = APIRouter(tags=["image"])


def _summary_dto_to_response(
    dto: ImageCapabilitySummaryDTO,
) -> ImageCapabilitySummaryItemResponse:
    return ImageCapabilitySummaryItemResponse(
        model_id=dto.model_id,
        provider=dto.provider,
        provider_model=dto.provider_model,
        capabilities=list(dto.capabilities),
        capability_summary=ImageModelCapabilitySummary.from_constraints(
            dto.size_constraints,
            dto.constraints,
        ),
        pricing=pricing_summary_to_response(dto.pricing),
    )


def _detail_dto_to_response(
    dto: ImageCapabilityDetailDTO,
) -> ImageCapabilityDetailResponse:
    return ImageCapabilityDetailResponse(
        model_id=dto.model_id,
        provider=dto.provider,
        provider_model=dto.provider_model,
        domain=dto.domain,
        capabilities=list(dto.capabilities),
        default_params=dict(dto.default_params),
        size_constraints=(dict(dto.size_constraints) if dto.size_constraints is not None else None),
        constraints=(dict(dto.constraints) if dto.constraints is not None else None),
        capability_summary=ImageModelCapabilitySummary.from_constraints(
            dto.size_constraints,
            dto.constraints,
        ),
        pricing=pricing_summary_to_response(dto.pricing),
        notes=dto.notes,
    )


@router.get(IMAGE_CAPABILITY_ROUTE, response_model=ImageCapabilityListResponse)
async def list_image_capabilities(
    service: ImageCapabilityApplicationService = Depends(get_image_capability_application_service),
) -> ImageCapabilityListResponse:
    """Return the lightweight capability list for every public image model.

    The shape mirrors what an agent needs for model selection: name,
    provider routing fields, supported capabilities, the flattened
    capability summary (size tiers / aspect ratios / quality levels /
    mode menu), and the user-side pricing summary. Heavy fields like
    raw ``default_params`` / ``size_constraints`` / ``constraints``
    stay on the detail surfaces.

    Models without an active catalog row (or without a curated
    ``display_name``) are filtered out -- this endpoint is public,
    and pre-public models should not leak into the response.
    """
    dtos = await service.list_summary()
    return ImageCapabilityListResponse(models=[_summary_dto_to_response(dto) for dto in dtos])


@router.get(
    IMAGE_CAPABILITY_ALL_ROUTE,
    response_model=ImageCapabilityDetailListResponse,
)
async def list_image_capabilities_full_detail(
    service: ImageCapabilityApplicationService = Depends(get_image_capability_application_service),
) -> ImageCapabilityDetailListResponse:
    """Return the full capability detail for every public image model.

    This is the bulk-sync surface; the payload is large because each
    item carries the raw YAML ``default_params`` / ``size_constraints``
    / ``constraints`` blocks. Agents should prefer the lightweight
    list and call ``/v1/image/capability/detail/{model}`` for the one
    model they actually picked.
    """
    dtos = await service.list_full()
    return ImageCapabilityDetailListResponse(models=[_detail_dto_to_response(dto) for dto in dtos])


@router.get(
    IMAGE_CAPABILITY_DETAIL_ROUTE,
    response_model=ImageCapabilityDetailResponse,
)
async def get_image_capability_detail(
    model: str,
    service: ImageCapabilityApplicationService = Depends(get_image_capability_application_service),
) -> ImageCapabilityDetailResponse:
    """Return capability detail for one model.

    ``model`` accepts the YAML ``model_id`` slug, the
    ``provider_model`` identifier, or the
    ``model_catalog.display_name`` curated by operators.
    Ambiguous identifiers (e.g. two catalog rows share a display
    name) are rejected as ``VALIDATION_ERROR`` so the caller can
    pick a more specific value.
    """
    dto = await service.get_detail(model)
    return _detail_dto_to_response(dto)


__all__ = [
    "router",
    "build_public_catalog_index",
    "catalog_index_key",
    "load_pricing_index",
    "CatalogIndexKey",
]
