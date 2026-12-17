"""Image-domain HTTP API (read surface + vision stub).

Three production-ready read routes plus one reservation stub:

* ``GET /v1/image/status`` -- domain health probe.
* ``GET /v1/image/models`` -- SQL-configured runtime selection surface
  (fans-in via :class:`ImageCatalogApplicationService`).
* ``POST /v1/image/vision`` -- reserved 501 stub.

The submit endpoints ``POST /v1/image/generations`` and
``POST /v1/image/edits`` live in :mod:`app.api.v1.image_jobs`; they
return ``202 Accepted`` with a ``task_id`` and are backed by the async
:class:`ImageJobApplicationService` + Redis Streams worker. The
synchronous handlers were removed because long-running image calls
(up to 900s) cannot be served safely behind HTTP / load-balancer /
CDN timeouts; the application-layer orchestrator
:class:`ImageGenerationApplicationService` is intentionally kept and
consumed by ``app.workers.image_job_worker`` to drive the actual
provider calls + OSS persistence + ``multimedia_usage`` billing.

The fan-in for ``/v1/image/models`` lives in the application layer
(P1-1 read-path service-ification). This module owns FastAPI routing,
request validation, and the narrow DTO -> Pydantic mapping for the
catalog read-path.
"""

from typing import Any

from fastapi import APIRouter, Body, Depends

from stabledge_mh.api.dependencies import (
    get_image_catalog_application_service,
    get_image_model_registry_service,
)
from stabledge_mh.api.schemas.response import (
    ConfiguredImageModelOptionResponse,
    ConfiguredImageModelsResponse,
    ImageModelCapabilitySummary,
    ImageProviderOptionResponse,
    ImageStatusResponse,
)
from stabledge_mh.api.v1._image_capability_projection import pricing_summary_to_response
from stabledge_mh.application.dto.image_catalog import (
    ImageCatalogModelDTO,
    ImageCatalogProviderGroupDTO,
)
from stabledge_mh.application.services.image_catalog_application_service import (
    ImageCatalogApplicationService,
)
from stabledge_mh.config.constants import (
    HEALTH_STATUS_OK,
    IMAGE_DOMAIN_HEALTH_MESSAGE,
    IMAGE_MODELS_ROUTE,
    IMAGE_STATUS_ROUTE,
    IMAGE_VISION_ROUTE,
)
from stabledge_mh.domain.exceptions.capability_not_implemented_exception import (
    CapabilityNotImplementedException,
)
from stabledge_mh.services.image_model_registry_service import ImageModelRegistryService

router = APIRouter(tags=["image"])


@router.get(IMAGE_STATUS_ROUTE, response_model=ImageStatusResponse)
async def image_domain_health(
    registry: ImageModelRegistryService = Depends(get_image_model_registry_service),
) -> ImageStatusResponse:
    """Image-domain health probe.

    Reports whether the image YAML/registry layer is loaded. The probe is
    deliberately narrow: it does **not** call any upstream provider, does
    **not** validate API keys, and does **not** enumerate models. Model
    discovery lives in two purpose-built endpoints:

    * ``GET /v1/image/provider-models`` -- admin/configuration catalog
      (YAML/registry).
    * ``GET /v1/image/models`` -- SQL-callable models with credentials.

    Three-tier health hierarchy:

    * ``GET /v1/health`` -- service-level liveness (process up).
    * ``GET /v1/admin/health`` -- admin module shell mounted.
    * ``GET /v1/image/status`` -- image domain registry loaded (this
      endpoint).
    """
    models = await registry.list_available_models()
    return ImageStatusResponse(
        status=HEALTH_STATUS_OK,
        message=IMAGE_DOMAIN_HEALTH_MESSAGE,
        model_count=len(models),
    )


def _catalog_model_dto_to_response(
    dto: ImageCatalogModelDTO,
) -> ConfiguredImageModelOptionResponse:
    return ConfiguredImageModelOptionResponse(
        model=dto.model_id,
        provider=dto.provider,
        provider_model=dto.provider_model_name,
        configured_endpoints=list(dto.configured_endpoints),
        uuid=dto.uuid,
        pricing_id=dto.pricing_id,
        display_name=dto.display_name,
        description=dto.description,
        default_params=dict(dto.default_params),
        size_constraints=(dict(dto.size_constraints) if dto.size_constraints is not None else None),
        constraints=(dict(dto.constraints) if dto.constraints is not None else None),
        capability_summary=ImageModelCapabilitySummary.from_constraints(
            dto.size_constraints,
            dto.constraints,
        ),
        pricing=pricing_summary_to_response(dto.pricing),
    )


def _provider_group_dto_to_response(
    dto: ImageCatalogProviderGroupDTO,
) -> ImageProviderOptionResponse:
    return ImageProviderOptionResponse(
        provider=dto.provider,
        models=list(dto.models),
    )


@router.get(IMAGE_MODELS_ROUTE, response_model=ConfiguredImageModelsResponse)
async def list_configured_image_models(
    service: ImageCatalogApplicationService = Depends(get_image_catalog_application_service),
) -> ConfiguredImageModelsResponse:
    """Return SQL-configured image models that can actually be called.

    Unlike ``/v1/image/provider-models`` (YAML/registry full catalog),
    this endpoint does not include YAML-only / inline catalog entries.
    It filters ``multimedia_models`` to active image endpoint rows that
    carry the credentials required by their provider (URL-style providers
    need ``base_url`` + key; SDK-style Vertex AI needs a key/ADC sentinel
    and ``extra_config.credential_kind``), then layers yaml-side
    capability data on top via the registry so UI consumers receive a
    single flattened ``capability_summary`` they can render directly
    into dropdowns without re-parsing yaml.

    Pool aggregation: ``multimedia_models`` is a credential pool, so a
    single logical model may have many active rows (failover / capacity
    members). Rows are grouped by
    ``(model_id, provider, provider_model_name)`` and projected as one
    configured model entry; ``configured_endpoints`` is unioned from
    YAML capabilities and any historical per-capability SQL rows.

    The fan-in itself lives in
    :class:`ImageCatalogApplicationService`; this route only owns the
    DTO -> Pydantic mapping.
    """
    payload = await service.list_models()
    return ConfiguredImageModelsResponse(
        models=[_catalog_model_dto_to_response(dto) for dto in payload.models],
        providers=[_provider_group_dto_to_response(group) for group in payload.providers],
    )


@router.post(IMAGE_VISION_ROUTE)
async def analyze_image_stub(
    body: dict[str, Any] | None = Body(default=None),
) -> None:
    """Reserve ``POST /v1/image/vision`` while the capability is not landed.

    The route is discoverable, the body is free-form JSON, and every
    call raises :class:`CapabilityNotImplementedException` (HTTP 501).

    :param body: ignored; declared so FastAPI accepts a JSON body
        without 415.
    :raises CapabilityNotImplementedException: always.
    """
    del body
    raise CapabilityNotImplementedException()
