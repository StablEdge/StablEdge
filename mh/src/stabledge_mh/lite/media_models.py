"""Image / video models of ``config.yaml`` as the server registries and key selectors.

A media model is one ``models[]`` entry (modality ``image`` / ``video``) on a
``providers[]`` entry whose ``type`` is a media catalogue row
(:mod:`app.lite.media_types`). Its ``config.catalog_model`` picks the
shipped YAML row that supplies sizes, defaults, constraints and
capabilities; ``config.provider_model`` may replace the upstream name.

A model is callable when it and its provider are enabled, the provider type
is a media type of the model's modality, the catalogue row exists and the
provider has an address. Every enabled key of the provider becomes one
credential (key failover as on the server); the credential's ``base_url``
and ``extra_config`` are what the server adapters expect for that type
(:func:`~app.lite.media_types.request_url`, :func:`~app.lite.media_types.auth_extra`).
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from stabledge_mh.domain.enums.capability_type_enum import CapabilityTypeEnum
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.video_model_config import VideoModelConfig
from stabledge_mh.lite.config_model import LiteConfig, LiteModelEntry, LiteProviderEntry
from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.lite.constants import MODALITY_IMAGE, MODALITY_VIDEO
from stabledge_mh.lite.media_types import (
    CatalogModel,
    MediaTypeSpec,
    auth_extra,
    effective_provider_model,
    media_base_url,
    media_concurrency,
    media_timeout_seconds,
    media_type_spec,
    model_catalog_row,
    provider_field_values,
    request_url,
)
from stabledge_mh.lite.registry import LiteCredentialResolver, OriginNotTrustedError
from stabledge_mh.services.yaml_image_model_loader import YamlImageModelEntry
from stabledge_mh.services.yaml_video_model_loader import YamlVideoModelEntry


@dataclass(frozen=True, slots=True)
class MediaModelBinding:
    """One callable image / video model with the entries it came from."""

    entry: LiteModelEntry
    provider: LiteProviderEntry
    spec: MediaTypeSpec
    row: CatalogModel
    provider_model: str
    base_url: str

    @property
    def model_id(self) -> str:
        return self.entry.model_id

    @property
    def timeout_seconds(self) -> int:
        return media_timeout_seconds(self.entry)

    @property
    def concurrency(self) -> int:
        return media_concurrency(self.entry)


def media_binding(
    config: LiteConfig, entry: LiteModelEntry, modality: str
) -> MediaModelBinding | None:
    """The callable form of ``entry``; ``None`` when it cannot be called now."""
    if entry.modality != modality or not entry.enabled:
        return None
    provider = config.provider(entry.provider)
    if provider is None or not provider.enabled:
        return None
    spec = media_type_spec(provider.type)
    if spec is None or spec.modality != modality:
        return None
    row = model_catalog_row(entry, spec)
    base_url = media_base_url(spec, provider)
    if row is None or not base_url:
        return None
    return MediaModelBinding(
        entry=entry,
        provider=provider,
        spec=spec,
        row=row,
        provider_model=effective_provider_model(entry, row),
        base_url=base_url,
    )


def media_bindings(config: LiteConfig, modality: str) -> list[MediaModelBinding]:
    """Every callable model of ``modality``, in file order."""
    result: list[MediaModelBinding] = []
    for entry in config.models:
        binding = media_binding(config, entry, modality)
        if binding is not None:
            result.append(binding)
    return result


def find_binding(store: ConfigStore, model_id: str, modality: str) -> MediaModelBinding | None:
    config = store.current
    entry = config.model(model_id)
    return media_binding(config, entry, modality) if entry is not None else None


def model_not_found(
    model_id: str, modality: str, status_code: int | None = None
) -> ValidationException:
    """The server registries' error (image: default status, video: 404)."""
    return ValidationException(
        f"{modality} model_id not found: {model_id}",
        code=ErrorCodeEnum.MODEL_NOT_FOUND,
        status_code=status_code,
    )


# ----- image -----


def image_model_config(binding: MediaModelBinding) -> ImageModelConfig:
    """Server shape of a callable image model (catalogue data, user's id and upstream name)."""
    entry = binding.row.entry
    assert isinstance(entry, YamlImageModelEntry)
    return ImageModelConfig(
        model_id=binding.model_id,
        provider=binding.spec.provider,
        provider_model_name=binding.provider_model,
        capability_type=CapabilityTypeEnum.IMAGE,
        timeout_seconds=binding.timeout_seconds,
        uuid=None,
        default_params=dict(entry.default_params),
        size_constraints=dict(entry.size_constraints) if entry.size_constraints else None,
        constraints=dict(entry.constraints) if entry.constraints else None,
        capabilities=entry.capabilities,
        notes=entry.notes,
    )


class LiteImageModelRegistry:
    """:class:`ImageModelRegistryService` over ``config.yaml`` (re-read on every call)."""

    def __init__(self, store: ConfigStore) -> None:
        self._store = store

    def bindings(self) -> list[MediaModelBinding]:
        return media_bindings(self._store.current, MODALITY_IMAGE)

    def binding(self, model_id: str) -> MediaModelBinding | None:
        return find_binding(self._store, model_id, MODALITY_IMAGE)

    async def get_model_config(self, model_id: str) -> ImageModelConfig:
        binding = self.binding(model_id)
        if binding is None:
            raise model_not_found(model_id, MODALITY_IMAGE)
        return image_model_config(binding)

    async def list_available_models(self) -> list[ImageModelConfig]:
        return [image_model_config(binding) for binding in self.bindings()]


# ----- video -----

_HTTP_NOT_FOUND = 404


def video_model_config(binding: MediaModelBinding) -> VideoModelConfig:
    """Server shape of a callable video model.

    ``constraints.rate_limits`` is the server's per-account submit pacing; the
    core paces by the model's ``max_concurrency`` instead, so it is left out.
    """
    entry = binding.row.entry
    assert isinstance(entry, YamlVideoModelEntry)
    constraints = dict(entry.constraints) if entry.constraints else None
    if constraints is not None:
        constraints.pop("rate_limits", None)
    return VideoModelConfig(
        model_id=binding.model_id,
        provider=binding.spec.provider.value,
        provider_model_name=binding.provider_model,
        timeout_seconds=binding.timeout_seconds,
        uuid=None,
        default_params=dict(entry.default_params),
        constraints=constraints,
        capabilities=entry.capabilities,
        notes=entry.notes,
    )


class LiteVideoModelRegistry:
    """:class:`VideoModelRegistryService` over ``config.yaml`` (re-read on every call)."""

    def __init__(self, store: ConfigStore) -> None:
        self._store = store

    def bindings(self) -> list[MediaModelBinding]:
        return media_bindings(self._store.current, MODALITY_VIDEO)

    def binding(self, model_id: str) -> MediaModelBinding | None:
        return find_binding(self._store, model_id, MODALITY_VIDEO)

    async def get_model_config(self, model_id: str) -> VideoModelConfig:
        binding = self.binding(model_id)
        if binding is None:
            raise model_not_found(model_id, MODALITY_VIDEO, _HTTP_NOT_FOUND)
        return video_model_config(binding)

    async def list_available_models(self) -> list[VideoModelConfig]:
        return [video_model_config(binding) for binding in self.bindings()]

    async def list_provider_models(self) -> list[VideoModelConfig]:
        """The capability routes describe the models the user can call.

        The server lists its YAML catalogue here; the core's catalogue rows
        are offered per type in ``provider-types`` (``catalog_models``), so the
        capability surface answers for the configured models instead.
        """
        return await self.list_available_models()


# ----- credentials -----


@dataclass(frozen=True, slots=True)
class _MediaTarget:
    """Credential stamp of a media model: the adapter key, no LLM runtime."""

    provider: ProviderEnum
    runtime: str | None = None


def binding_credentials(
    resolver: LiteCredentialResolver, binding: MediaModelBinding
) -> list[ProviderCredential]:
    """Credentials of ``binding``, lowest key priority first, shaped for the adapter.

    :raises OriginNotTrustedError: every key with a secret waits for the user to
        approve the provider's address.
    """
    credentials, blocked = resolver.credentials_for(
        binding.provider, _MediaTarget(provider=binding.spec.provider)
    )
    if not credentials and blocked:
        raise OriginNotTrustedError(binding.provider.id, blocked)
    url = request_url(binding.spec, binding.base_url, binding.provider_model)
    # Declared entry fields (project id, region...) travel with the key, so an
    # adapter built per credential gets everything it needs.
    extra = {
        **provider_field_values(binding.spec, binding.provider),
        **auth_extra(binding.spec, binding.provider.auth_style),
    }
    return [
        replace(credential, base_url=url, extra_config=dict(extra) or None)
        for credential in sorted(credentials, key=lambda item: item.priority)
    ]


class LiteMediaKeySelector:
    """``select_keys`` of the image / video key selector protocols.

    The model id pins the provider entry; an empty list makes the service
    answer ``PROVIDER_KEY_UNAVAILABLE`` as on the server.
    """

    def __init__(self, store: ConfigStore, resolver: LiteCredentialResolver, modality: str) -> None:
        self._store = store
        self._resolver = resolver
        self._modality = modality

    async def select_keys(
        self,
        provider: ProviderEnum,
        *,
        model_id: str | None = None,
        provider_model_name: str | None = None,
    ) -> list[ProviderCredential]:
        if model_id is None:
            return []
        binding = find_binding(self._store, model_id, self._modality)
        if binding is None or binding.spec.provider != provider:
            return []
        return binding_credentials(self._resolver, binding)


__all__ = [
    "LiteImageModelRegistry",
    "LiteMediaKeySelector",
    "LiteVideoModelRegistry",
    "MediaModelBinding",
    "binding_credentials",
    "find_binding",
    "image_model_config",
    "media_binding",
    "media_bindings",
    "model_not_found",
    "video_model_config",
]
