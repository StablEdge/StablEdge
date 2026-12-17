from typing import Any, Iterable, Mapping, Protocol

from stabledge_mh.config.constants import DEFAULT_IMAGE_TIMEOUT_SECONDS
from stabledge_mh.domain.enums.capability_type_enum import CapabilityTypeEnum
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.services.yaml_image_model_loader import (
    YamlImageModelEntry,
    YamlImageModelLoaderError,
)


class ImageModelRegistryService(Protocol):
    """Protocol for resolving image-domain model configurations.

    The protocol is intentionally separate from text-domain
    ``ModelRegistryService`` because:

    1. ``ModelRegistryService.RegisteredModel`` carries text-only fields
       (``default_temperature`` / ``default_max_tokens``).
    2. The image domain reads from the settings inline catalog, not from
       the ``model_config`` PG table.

    A SQL convergence will introduce a SqlAlchemy implementation that
    reads ``model_config`` rows whose ``capability_type`` is ``image`` /
    ``vision`` and returns the same ``ImageModelConfig`` shape.
    """

    async def get_model_config(self, model_id: str) -> ImageModelConfig:
        """Resolve an image-domain model configuration for gateway traffic.

        :param model_id: client-supplied model slug.
        :return: ``ImageModelConfig`` with provider routing metadata.
        :raises ValidationException: when ``model_id`` is unknown.
        """
        ...

    async def list_available_models(self) -> list[ImageModelConfig]:
        """Return non-sensitive model options callers may choose from.

        This is the discovery surface behind ``GET /v1/image/provider-models``
        (the admin/configuration catalog). ``GET /v1/image/status`` only
        reads ``len(...)`` of the result for its ``model_count`` field, and
        ``GET /v1/image/models`` overlays this metadata on top of SQL rows.
        Implementations must not include credentials or provider endpoint
        secrets; only routing/model metadata already safe for callers.
        """
        ...


class InMemoryImageModelRegistry(ImageModelRegistryService):
    """In-memory registry backed by ``settings.image_models_inline`` plus
    optional provider-subdomain YAML entries.

    YAML side-load: at construction time, callers may
    pass a list of ``YamlImageModelEntry`` produced by
    ``YamlImageModelLoader``. The merged index honours the priority
    rules below:

    1. ``inline_catalog`` ``model_id`` matches YAML ``model_id`` →
       inline entry wins for ``provider`` / ``provider_model_name`` /
       ``timeout_seconds`` / ``capability_type``; YAML supplies
       ``default_params`` / ``size_constraints`` / ``capabilities``.
    2. Inline entry without a YAML match keeps its previous behaviour
       (default-value compatibility).
    3. YAML entry without an inline counterpart becomes a standalone
       index entry; ``model_id`` and ``provider_model`` from the YAML
       are used directly.
    4. Duplicate ``model_id`` between two YAML entries (different
       providers) raises ``ValueError``: the inline / SQL truth source
       must disambiguate before reaching the registry.
    """

    def __init__(
        self,
        inline_catalog: Mapping[str, Mapping[str, Any]],
        default_capability: CapabilityTypeEnum = CapabilityTypeEnum.IMAGE,
        default_timeout_seconds: int = DEFAULT_IMAGE_TIMEOUT_SECONDS,
        yaml_entries: Iterable[YamlImageModelEntry] | None = None,
    ) -> None:
        """
        :param inline_catalog: mapping of model_id -> raw config dict from
            ``Settings.image_models_inline``.
        :param default_capability: capability assigned when an entry omits
            ``capability_type``; ``IMAGE`` keeps existing dev configs working.
        :param default_timeout_seconds: fallback timeout when an entry omits
            ``timeout_seconds``.
        :param yaml_entries: optional list of YAML model entries produced by
            ``YamlImageModelLoader``. ``None`` keeps the registry behaving
            inline-only.
        """
        yaml_entries_list = list(yaml_entries or [])
        yaml_by_model_id, yaml_by_provider_model = self._index_yaml_entries(yaml_entries_list)

        index: dict[str, ImageModelConfig] = {}
        for model_id, spec in inline_catalog.items():
            yaml_match = yaml_by_model_id.get(model_id)
            if yaml_match is None:
                provider_model_name = spec.get("provider_model_name")
                if isinstance(provider_model_name, str):
                    yaml_match = yaml_by_provider_model.get(provider_model_name)
            index[model_id] = self._build_record(
                model_id=model_id,
                spec=spec,
                default_capability=default_capability,
                default_timeout_seconds=default_timeout_seconds,
                yaml_entry=yaml_match,
            )

        for entry in yaml_entries_list:
            if entry.model_id in index:
                continue
            index[entry.model_id] = self._build_record_from_yaml(
                entry=entry,
                default_capability=default_capability,
                default_timeout_seconds=default_timeout_seconds,
            )

        self._index = index

    @staticmethod
    def _index_yaml_entries(
        entries: list[YamlImageModelEntry],
    ) -> tuple[dict[str, YamlImageModelEntry], dict[str, YamlImageModelEntry]]:
        by_model_id: dict[str, YamlImageModelEntry] = {}
        by_provider_model: dict[str, YamlImageModelEntry] = {}
        for entry in entries:
            if entry.model_id in by_model_id:
                raise YamlImageModelLoaderError(
                    f"YAML model_id '{entry.model_id}' is declared in two "
                    f"provider subdomains (currently "
                    f"{by_model_id[entry.model_id].provider.value} and "
                    f"{entry.provider.value}); the inline catalog must "
                    f"disambiguate before reaching the registry"
                )
            by_model_id[entry.model_id] = entry
            by_provider_model.setdefault(entry.provider_model, entry)
        return by_model_id, by_provider_model

    @staticmethod
    def _build_record_from_yaml(
        *,
        entry: YamlImageModelEntry,
        default_capability: CapabilityTypeEnum,
        default_timeout_seconds: int,
    ) -> ImageModelConfig:
        return ImageModelConfig(
            model_id=entry.model_id,
            provider=entry.provider,
            provider_model_name=entry.provider_model,
            capability_type=default_capability,
            timeout_seconds=default_timeout_seconds,
            uuid=None,
            default_params=dict(entry.default_params),
            size_constraints=(dict(entry.size_constraints) if entry.size_constraints else None),
            constraints=(dict(entry.constraints) if entry.constraints else None),
            capabilities=entry.capabilities,
            notes=entry.notes,
        )

    @staticmethod
    def _build_record(
        *,
        model_id: str,
        spec: Mapping[str, Any],
        default_capability: CapabilityTypeEnum,
        default_timeout_seconds: int,
        yaml_entry: YamlImageModelEntry | None = None,
    ) -> ImageModelConfig:
        """Convert one raw settings entry into a typed ``ImageModelConfig``.

        Fail-fast on misconfigurations (unknown provider, malformed capability)
        so that broken catalogs surface at app startup rather than first call.
        """
        try:
            provider = ProviderEnum(spec["provider"])
        except KeyError as exc:
            raise ValueError(f"image model '{model_id}' missing required field 'provider'") from exc
        except ValueError as exc:
            raise ValueError(
                f"image model '{model_id}' has unknown provider: {spec.get('provider')!r}"
            ) from exc

        provider_model_name = spec.get("provider_model_name")
        if not isinstance(provider_model_name, str) or not provider_model_name.strip():
            raise ValueError(
                f"image model '{model_id}' missing required field 'provider_model_name'"
            )

        capability_raw = spec.get("capability_type")
        if capability_raw is None:
            capability = default_capability
        else:
            try:
                capability = CapabilityTypeEnum(capability_raw)
            except ValueError as exc:
                raise ValueError(
                    f"image model '{model_id}' has unknown capability_type: {capability_raw!r}"
                ) from exc

        timeout_seconds = int(spec.get("timeout_seconds", default_timeout_seconds))
        if timeout_seconds <= 0:
            raise ValueError(f"image model '{model_id}' must have timeout_seconds > 0")

        default_params_raw = spec.get("default_params", {})
        if not isinstance(default_params_raw, Mapping):
            raise ValueError(
                f"image model '{model_id}' default_params must be a mapping when "
                f"present; got {type(default_params_raw).__name__}"
            )
        default_params: dict[str, Any] = dict(default_params_raw)

        size_constraints_raw = spec.get("size_constraints")
        if size_constraints_raw is not None and not isinstance(size_constraints_raw, Mapping):
            raise ValueError(
                f"image model '{model_id}' size_constraints must be a mapping or None; "
                f"got {type(size_constraints_raw).__name__}"
            )
        size_constraints: dict[str, Any] | None = (
            dict(size_constraints_raw) if size_constraints_raw is not None else None
        )

        constraints_raw = spec.get("constraints")
        if constraints_raw is not None and not isinstance(constraints_raw, Mapping):
            raise ValueError(
                f"image model '{model_id}' constraints must be a mapping or None; "
                f"got {type(constraints_raw).__name__}"
            )
        constraints: dict[str, Any] | None = (
            dict(constraints_raw) if constraints_raw is not None else None
        )

        capabilities_raw = spec.get("capabilities", [])
        if not isinstance(capabilities_raw, (list, tuple, frozenset, set)):
            raise ValueError(
                f"image model '{model_id}' capabilities must be a sequence; "
                f"got {type(capabilities_raw).__name__}"
            )
        capabilities_resolved: list[RouteCapabilityEnum] = []
        for raw in capabilities_raw:
            try:
                capabilities_resolved.append(RouteCapabilityEnum(raw))
            except ValueError as exc:
                raise ValueError(
                    f"image model '{model_id}' has unknown capability: {raw!r}"
                ) from exc

        # YAML augmentation: merge YAML-side default_params /
        # size_constraints / constraints / capabilities only when the
        # inline entry leaves them empty, so the inline catalog stays the
        # explicit override surface.
        # ``notes`` has no inline counterpart — the inline catalog never
        # carries free-form text — so it is always copied from the YAML
        # entry verbatim when present.
        notes: str | None = None
        if yaml_entry is not None:
            if not default_params:
                default_params = dict(yaml_entry.default_params)
            if size_constraints is None and yaml_entry.size_constraints is not None:
                size_constraints = dict(yaml_entry.size_constraints)
            if constraints is None and yaml_entry.constraints is not None:
                constraints = dict(yaml_entry.constraints)
            if not capabilities_resolved and yaml_entry.capabilities:
                capabilities_resolved = list(yaml_entry.capabilities)
            notes = yaml_entry.notes

        return ImageModelConfig(
            model_id=model_id,
            provider=provider,
            provider_model_name=provider_model_name,
            capability_type=capability,
            timeout_seconds=timeout_seconds,
            uuid=None,
            default_params=default_params,
            size_constraints=size_constraints,
            constraints=constraints,
            capabilities=frozenset(capabilities_resolved),
            notes=notes,
        )

    async def get_model_config(self, model_id: str) -> ImageModelConfig:
        record = self._index.get(model_id)
        if record is None:
            raise ValidationException(
                f"image model_id not found: {model_id}",
                code=ErrorCodeEnum.MODEL_NOT_FOUND,
            )
        return record

    async def list_available_models(self) -> list[ImageModelConfig]:
        """Return the in-memory/YAML model catalog sorted for stable UI use."""
        return [self._index[k] for k in sorted(self._index)]

    def has_model(self, model_id: str) -> bool:
        """Synchronous lookup helper for startup health checks."""
        return model_id in self._index
