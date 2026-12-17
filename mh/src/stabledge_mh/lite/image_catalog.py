"""Image model list and capability services of the Me core (§11.4 three).

``GET /v1/image/models`` and ``GET /v1/image/capability*`` are the server
routes; these services stand in for :class:`ImageCatalogApplicationService`
and :class:`ImageCapabilityApplicationService`. The server joins its SQL
endpoint rows, the public ``model_catalog`` and pricing; the core answers
from the callable models of ``config.yaml`` (re-read on every call):

* ``model_id`` is the configured model id (the server shows the catalogue
  ``display_name`` on the capability routes; the core has no curated names);
* ``configured_endpoints`` / ``capabilities`` are the model's capabilities;
* ``display_name`` is the model's ``display_name`` in ``config.yaml`` (or ``null``);
* ``uuid``, ``pricing_id``, ``description`` and ``pricing``
  are ``null`` (no catalogue rows, no prices).

The capability detail resolves the configured model id first, then the
upstream model name; a name two models share is ``400 VALIDATION_ERROR``,
no match ``404 MODEL_NOT_FOUND``, as on the server.
"""

from __future__ import annotations

from http import HTTPStatus

from stabledge_mh.application.dto.image_capability import (
    ImageCapabilityDetailDTO,
    ImageCapabilitySummaryDTO,
)
from stabledge_mh.application.dto.image_catalog import (
    ImageCatalogListDTO,
    ImageCatalogModelDTO,
    ImageCatalogProviderGroupDTO,
)
from stabledge_mh.config.constants import PUBLIC_IMAGE_DOMAIN
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.lite.media_models import LiteImageModelRegistry


def _capabilities(config: ImageModelConfig) -> tuple[str, ...]:
    return tuple(sorted(capability.value for capability in config.capabilities))


def _copy(value: dict | None) -> dict | None:
    return dict(value) if value is not None else None


class LiteImageCatalogService:
    """``list_models`` of :class:`ImageCatalogApplicationService` over ``config.yaml``."""

    def __init__(self, registry: LiteImageModelRegistry) -> None:
        self._registry = registry

    def _display_name(self, model_id: str) -> str | None:
        binding = self._registry.binding(model_id)
        return binding.entry.display_name if binding is not None else None

    async def list_models(self) -> ImageCatalogListDTO:
        configs = sorted(
            await self._registry.list_available_models(), key=lambda item: item.model_id
        )
        models = tuple(
            ImageCatalogModelDTO(
                model_id=config.model_id,
                provider=config.provider.value,
                provider_model_name=config.provider_model_name,
                configured_endpoints=_capabilities(config),
                uuid=None,
                pricing_id=None,
                display_name=self._display_name(config.model_id),
                description=None,
                default_params=dict(config.default_params),
                size_constraints=_copy(config.size_constraints),
                constraints=_copy(config.constraints),
                pricing=None,
            )
            for config in configs
        )
        by_provider: dict[str, set[str]] = {}
        for config in configs:
            by_provider.setdefault(config.provider.value, set()).add(config.model_id)
        providers = tuple(
            ImageCatalogProviderGroupDTO(provider=provider, models=tuple(sorted(model_ids)))
            for provider, model_ids in sorted(by_provider.items())
        )
        return ImageCatalogListDTO(models=models, providers=providers)


class LiteImageCapabilityService:
    """Read methods of :class:`ImageCapabilityApplicationService` over ``config.yaml``."""

    def __init__(self, registry: LiteImageModelRegistry) -> None:
        self._registry = registry

    async def _configs(self) -> list[ImageModelConfig]:
        return sorted(await self._registry.list_available_models(), key=lambda item: item.model_id)

    @staticmethod
    def _summary(config: ImageModelConfig) -> ImageCapabilitySummaryDTO:
        return ImageCapabilitySummaryDTO(
            model_id=config.model_id,
            provider=config.provider.value,
            provider_model=config.provider_model_name,
            capabilities=_capabilities(config),
            size_constraints=_copy(config.size_constraints),
            constraints=_copy(config.constraints),
            pricing=None,
        )

    @staticmethod
    def _detail(config: ImageModelConfig) -> ImageCapabilityDetailDTO:
        return ImageCapabilityDetailDTO(
            model_id=config.model_id,
            provider=config.provider.value,
            provider_model=config.provider_model_name,
            domain=PUBLIC_IMAGE_DOMAIN,
            capabilities=_capabilities(config),
            default_params=dict(config.default_params),
            size_constraints=_copy(config.size_constraints),
            constraints=_copy(config.constraints),
            pricing=None,
            notes=config.notes,
        )

    async def list_summary(self) -> tuple[ImageCapabilitySummaryDTO, ...]:
        return tuple(self._summary(config) for config in await self._configs())

    async def list_full(self) -> tuple[ImageCapabilityDetailDTO, ...]:
        return tuple(self._detail(config) for config in await self._configs())

    async def get_detail(self, requested_model: str) -> ImageCapabilityDetailDTO:
        configs = await self._configs()
        matches = [config for config in configs if config.model_id == requested_model]
        if not matches:
            matches = [
                config for config in configs if config.provider_model_name == requested_model
            ]
        if len(matches) > 1:
            raise ValidationException(
                f"image model identifier is ambiguous: {requested_model}; use the model id",
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=HTTPStatus.BAD_REQUEST,
            )
        if not matches:
            raise ValidationException(
                f"image model not found: {requested_model}",
                code=ErrorCodeEnum.MODEL_NOT_FOUND,
                status_code=HTTPStatus.NOT_FOUND,
            )
        return self._detail(matches[0])


__all__ = ["LiteImageCapabilityService", "LiteImageCatalogService"]
