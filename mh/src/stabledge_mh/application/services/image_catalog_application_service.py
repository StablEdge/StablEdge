"""Application service backing ``GET /v1/image/models``.

The catalog read-path is the configurator-style discovery surface: it
returns SQL ``multimedia_models`` rows that have enough runtime
credentials to be called, optionally overlaid with the YAML capability
data the registry resolves. The service composes:

* ``MultimediaModelRepository`` -> source of pool rows (one per
  endpoint-kind credential set).
* ``ImageModelRegistryService`` -> source of capability metadata
  (YAML ``ImageModelConfig``).
* ``ModelCatalogRepository`` -> source of operator-curated
  ``display_name`` / ``description`` / ``pricing_id`` bindings.
* ``PricingRepository`` -> source of the rate sheet.

The service shares the catalog + pricing fan-in helpers and the
pricing summary projection with
:mod:`app.application.services.image_capability_application_service`
so the two surfaces stay in lockstep on what "public binding" / "no
published rate" means.

The module deliberately stays free of ``app.api.schemas.*`` /
``fastapi`` / ``pydantic`` imports (P1 plan §"分层边界（关键）").
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.application.dto.image_catalog import (
    ImageCatalogListDTO,
    ImageCatalogModelDTO,
    ImageCatalogProviderGroupDTO,
)
from stabledge_mh.application.services.image_capability_application_service import (
    build_pricing_summary_dto,
    build_public_catalog_index,
    catalog_index_key,
    load_pricing_index,
)
from stabledge_mh.config.constants import (
    ENDPOINT_IMAGE_GENERATION,
    PUBLIC_IMAGE_DOMAIN,
)
from stabledge_mh.domain.enums.model_status_enum import ModelStatusEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.providers.image.vertex_ai.vertex_ai_constants import (
    CREDENTIAL_KIND_API_KEY,
    CREDENTIAL_KIND_PROJECT_ADC,
)
from stabledge_mh.repo.model_catalog_repository import (
    ModelCatalogRecord,
    ModelCatalogRepository,
)
from stabledge_mh.repo.multimedia_model_repository import (
    MultimediaModelRecord,
    MultimediaModelRepository,
)
from stabledge_mh.repo.pricing_repository import PricingRecord, PricingRepository
from stabledge_mh.services.image_model_registry_service import ImageModelRegistryService


def _is_configured_image_row(row: MultimediaModelRecord) -> bool:
    """Return whether an active SQL row has enough config to be callable.

    URL-style providers require ``base_url`` plus a key. Vertex AI is
    SDK-backed, so its SQL row only needs a key/ADC sentinel plus
    ``extra_config.credential_kind``. The predicate matches the
    historical
    :func:`app.api.v1.image._is_configured_image_row` exactly so the
    wire response cannot drift after the read-path moves into the
    application layer.
    """
    if row.status != ModelStatusEnum.ACTIVE.value:
        return False
    if not (row.api_key_ciphertext or "").strip():
        return False

    if row.provider == ProviderEnum.VERTEX_AI.value:
        extra = row.extra_config or {}
        kind = extra.get("credential_kind")
        return kind in {CREDENTIAL_KIND_API_KEY, CREDENTIAL_KIND_PROJECT_ADC}

    return bool((row.base_url or "").strip())


# Public name for the shared callability predicate (public price list admission).
is_configured_image_row = _is_configured_image_row


def _resolve_configured_endpoints(
    rows: list[MultimediaModelRecord],
    config: ImageModelConfig | None,
) -> tuple[str, ...]:
    """Return the sorted endpoint kinds the configured row group can serve.

    SQL remains the gating signal for callability: no active row means
    the model never appears here. Once a row exists, the YAML model
    config is the source of truth for the capability surface; the SQL
    row is a runtime credential, not a capability inventory.
    """
    sql_kinds = {row.endpoint_kind for row in rows}
    yaml_caps = (
        {capability.value for capability in config.capabilities} if config is not None else set()
    )
    return tuple(sorted(yaml_caps | sql_kinds))


resolve_configured_endpoints = _resolve_configured_endpoints


def _params_from_sql_extra(
    anchor: MultimediaModelRecord,
) -> tuple[
    dict[str, Any],
    dict[str, Any] | None,
    dict[str, Any] | None,
]:
    """Fallback parameter projection when the YAML config is missing.

    The route never fails the whole listing on a single missing YAML
    config: it reads ``default_params`` / ``size_constraints`` /
    ``constraints`` from ``extra_config`` so the SQL row's
    capabilities still surface.
    """
    extra = anchor.extra_config or {}
    default_params_raw = extra.get("default_params") or {}
    default_params = dict(default_params_raw) if isinstance(default_params_raw, dict) else {}
    size_constraints_raw = extra.get("size_constraints")
    size_constraints = (
        dict(size_constraints_raw) if isinstance(size_constraints_raw, dict) else None
    )
    constraints_raw = extra.get("constraints")
    constraints = dict(constraints_raw) if isinstance(constraints_raw, dict) else None
    return default_params, size_constraints, constraints


class ImageCatalogApplicationService:
    """Read-path application service for ``GET /v1/image/models``.

    Returns the DTO list documented in
    :mod:`app.application.dto.image_catalog`. The router projects the
    DTOs into the Pydantic
    :class:`ConfiguredImageModelsResponse` shape; it is the sole site
    that maps DTO to wire fields.
    """

    def __init__(
        self,
        *,
        multimedia_repository: MultimediaModelRepository,
        registry: ImageModelRegistryService,
        catalog_repository: ModelCatalogRepository,
        pricing_repository: PricingRepository,
    ) -> None:
        self._multimedia_repository = multimedia_repository
        self._registry = registry
        self._catalog_repository = catalog_repository
        self._pricing_repository = pricing_repository

    async def list_models(self) -> ImageCatalogListDTO:
        rows = await self._multimedia_repository.list_all(domain=PUBLIC_IMAGE_DOMAIN)
        configured_rows = [row for row in rows if _is_configured_image_row(row)]

        grouped: dict[tuple[str, str, str], list[MultimediaModelRecord]] = {}
        for row in configured_rows:
            grouped.setdefault((row.model_id, row.provider, row.provider_model_name), []).append(
                row
            )

        catalog_rows = await self._catalog_repository.list_active_by_domain(
            domain=PUBLIC_IMAGE_DOMAIN
        )
        catalog_index = build_public_catalog_index(catalog_rows)
        pricing_index = await load_pricing_index(
            pricing_repository=self._pricing_repository,
            catalog_rows=catalog_index.values(),
        )

        models: list[ImageCatalogModelDTO] = []
        for _, group_rows in sorted(grouped.items()):
            anchor = next(
                (row for row in group_rows if row.endpoint_kind == ENDPOINT_IMAGE_GENERATION),
                group_rows[0],
            )
            try:
                config = await self._registry.get_model_config(anchor.model_id)
            except ValidationException:
                config = None
            catalog = catalog_index.get(
                catalog_index_key(anchor.provider, anchor.provider_model_name)
            )
            models.append(
                self._row_group_to_dto(
                    group_rows,
                    config=config,
                    catalog=catalog,
                    pricing_index=pricing_index,
                    anchor=anchor,
                )
            )

        providers = self._aggregate_providers(models)

        return ImageCatalogListDTO(models=tuple(models), providers=providers)

    @staticmethod
    def _row_group_to_dto(
        rows: list[MultimediaModelRecord],
        *,
        config: ImageModelConfig | None,
        catalog: ModelCatalogRecord | None,
        pricing_index: dict[int, PricingRecord],
        anchor: MultimediaModelRecord,
    ) -> ImageCatalogModelDTO:
        if config is not None:
            default_params: dict[str, Any] = dict(config.default_params)
            size_constraints = (
                dict(config.size_constraints) if config.size_constraints is not None else None
            )
            constraints = dict(config.constraints) if config.constraints is not None else None
        else:
            default_params, size_constraints, constraints = _params_from_sql_extra(anchor)

        return ImageCatalogModelDTO(
            model_id=anchor.model_id,
            provider=anchor.provider,
            provider_model_name=anchor.provider_model_name,
            configured_endpoints=_resolve_configured_endpoints(rows, config),
            uuid=anchor.uuid,
            pricing_id=catalog.pricing_id if catalog is not None else None,
            display_name=catalog.display_name if catalog is not None else None,
            description=catalog.description if catalog is not None else None,
            default_params=default_params,
            size_constraints=size_constraints,
            constraints=constraints,
            pricing=build_pricing_summary_dto(catalog, pricing_index),
        )

    @staticmethod
    def _aggregate_providers(
        models: list[ImageCatalogModelDTO],
    ) -> tuple[ImageCatalogProviderGroupDTO, ...]:
        provider_models: dict[str, list[str]] = {}
        for model in models:
            provider_models.setdefault(model.provider, []).append(model.model_id)
        return tuple(
            ImageCatalogProviderGroupDTO(
                provider=provider,
                models=tuple(sorted(set(model_ids))),
            )
            for provider, model_ids in sorted(provider_models.items())
        )


__all__ = [
    "ImageCatalogApplicationService",
    "is_configured_image_row",
    "resolve_configured_endpoints",
]
