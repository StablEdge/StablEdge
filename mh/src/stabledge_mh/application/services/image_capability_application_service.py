"""Application service backing the public ``/v1/image/capability*`` API.

Responsibilities:

* Combine the image model registry (YAML / SQL), the
  ``model_catalog`` (display name binding) and the
  ``pricing`` table (rate sheet) into application DTOs the router
  layer can project into Pydantic responses.
* Apply the public-visibility predicates so the read-path layer never
  surfaces pre-public catalog rows or out-of-window pricing rules.

The module deliberately depends only on ``app.application.dto.*`` and
``app.domain.*`` / ``app.repo.*`` / ``app.services.*``. It MUST NOT
import ``app.api.schemas.*`` / ``fastapi`` / ``pydantic`` (P1 plan
acceptance §"分层边界（关键）").

The fan-in helpers below are exposed as module-level functions so the
sibling :mod:`app.application.services.image_catalog_application_service`
can share the catalog / pricing index plumbing without dragging in the
HTTP layer.
"""

from __future__ import annotations

from http import HTTPStatus
from typing import Iterable, Sequence

from stabledge_mh.application.dto.image_capability import (
    ImageCapabilityDetailDTO,
    ImageCapabilityPricingSummaryDTO,
    ImageCapabilitySummaryDTO,
)
from stabledge_mh.config.constants import (
    PUBLIC_CATALOG_STATUS_ACTIVE,
    PUBLIC_CATALOG_VISIBILITY,
    PUBLIC_IMAGE_DOMAIN,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.pricing_mode_enum import PricingModeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.repo.model_catalog_repository import (
    ModelCatalogRecord,
    ModelCatalogRepository,
)
from stabledge_mh.repo.pricing_repository import PricingRecord, PricingRepository
from stabledge_mh.services.image_model_registry_service import ImageModelRegistryService
from stabledge_mh.services.pricing_rule_window import is_pricing_rule_active_now

# ---------------------------------------------------------------------------
# Pure helpers (shared with the catalog application service and tests)
# ---------------------------------------------------------------------------

# Typed key for the ``(provider, provider_model_name)`` pair used to
# bind a registry-resolved :class:`ImageModelConfig` to the matching
# :class:`ModelCatalogRecord`. Kept as a named alias so call sites
# read as data, not as ad-hoc tuples.
CatalogIndexKey = tuple[str, str]


def catalog_index_key(provider: str, provider_model_name: str) -> CatalogIndexKey:
    """Return the canonical ``(provider, provider_model_name)`` index key."""
    return (provider, provider_model_name)


def build_public_catalog_index(
    catalog_rows: Iterable[ModelCatalogRecord],
) -> dict[CatalogIndexKey, ModelCatalogRecord]:
    """Project active catalog rows into the public capability index.

    Eligibility rules:

    * ``visibility == 'public'`` so ``internal`` / ``hidden`` rows never
      leak through ``/v1/image/capability*`` even though
      :meth:`ModelCatalogRepository.list_active_by_domain` only filters
      ``status='active'``. The capability surface is the user-facing
      slice and must mirror the visibility gate enforced on
      ``/v1/model-catalog`` and ``/v1/llm/public-models``.
    * Non-empty ``display_name`` because the public surface uses
      ``display_name`` as the model identifier; rows without one would
      surface as ``model_id=null`` in the response, which is not a
      contract we want to expose.
    * Populated provider routing fields (``provider`` /
      ``provider_model_name``) so the projection has a real
      ``(provider, provider_model_name)`` key to join against the
      runtime registry.

    Duplicate ``(provider, provider_model_name)`` rows preserve the
    catalog repository's ``sort_order`` / ``id`` ordering: the first
    eligible row wins.
    """
    index: dict[CatalogIndexKey, ModelCatalogRecord] = {}
    for row in catalog_rows:
        if str(row.visibility) != PUBLIC_CATALOG_VISIBILITY:
            continue
        if not row.display_name:
            continue
        provider = row.provider
        provider_model_name = row.provider_model_name
        if provider is None or provider_model_name is None:
            continue
        index.setdefault(
            catalog_index_key(provider, provider_model_name),
            row,
        )
    return index


async def load_pricing_index(
    *,
    pricing_repository: PricingRepository,
    catalog_rows: Iterable[ModelCatalogRecord],
) -> dict[int, PricingRecord]:
    """Batch-fetch the pricing rows referenced by ``catalog_rows``.

    A single ``list_by_ids`` call replaces the N-row ``get_by_id`` loop
    the route would otherwise have to issue when projecting K models.
    """
    pricing_ids = {row.pricing_id for row in catalog_rows if row.pricing_id is not None}
    if not pricing_ids:
        return {}
    return await pricing_repository.list_by_ids(pricing_ids)


def build_pricing_summary_dto(
    catalog: ModelCatalogRecord | None,
    pricing_index: dict[int, PricingRecord],
) -> ImageCapabilityPricingSummaryDTO | None:
    """Resolve the pricing summary for one model into a DTO.

    Returns ``None`` when the model has no catalog binding, when the
    catalog row has no ``pricing_id``, when the ``pricing_id`` does
    not resolve to a row in ``pricing_index``, or when the resolved
    row is not active and currently effective (see
    :func:`is_pricing_rule_active_now`). Pre-public / retired pricing
    MUST NOT leak through the public surfaces even if the catalog row
    still references it.
    """
    if catalog is None or catalog.pricing_id is None:
        return None
    pricing = pricing_index.get(catalog.pricing_id)
    if pricing is None:
        return None
    if not is_pricing_rule_active_now(pricing):
        return None
    if pricing.pricing_mode != PricingModeEnum.PER_TOKEN.value:
        return ImageCapabilityPricingSummaryDTO(
            price_per_image=pricing.price_per_image,
            currency=pricing.currency,
            dimension_multipliers=dict(pricing.dimension_multipliers or {}),
            pricing_mode=pricing.pricing_mode,
        )
    return ImageCapabilityPricingSummaryDTO(
        price_per_image=pricing.price_per_image,
        currency=pricing.currency,
        dimension_multipliers=dict(pricing.dimension_multipliers or {}),
        pricing_mode=pricing.pricing_mode,
        price_per_million_input_tokens=pricing.price_per_million_input_tokens,
        price_per_million_image_input_tokens=pricing.price_per_million_image_input_tokens,
        price_per_million_cache_read_input_tokens=(
            pricing.price_per_million_cache_read_input_tokens
        ),
        price_per_million_output_tokens=pricing.price_per_million_output_tokens,
        price_per_million_thoughts_tokens=pricing.price_per_million_thoughts_tokens,
        fallback_price_per_image=pricing.fallback_price_per_image,
        tokens_multiplier=pricing.tokens_multiplier,
        price_per_million_text_output_tokens=pricing.price_per_million_text_output_tokens,
    )


def _capabilities_to_tuple(config: ImageModelConfig) -> tuple[str, ...]:
    """Return the registry capabilities as a sorted tuple of strings.

    Sorting yields a stable wire order across requests; the in-memory
    ``frozenset`` itself has no iteration guarantee.
    """
    return tuple(sorted(capability.value for capability in config.capabilities))


def _model_not_found(requested_model: str, reason: str | None = None) -> ValidationException:
    """Build the canonical capability-detail 404.

    The ``reason`` clause is appended when the resolver can prove WHY
    the public surface refused the request (for example: a matching
    catalog row exists but its ``visibility`` is ``internal``). The
    reasonless variant stays the default so unknown identifiers do
    not leak operational hints to anonymous callers.
    """
    message = f"image model not exposed via capability API: {requested_model}"
    if reason:
        message = f"{message}; {reason}"
    return ValidationException(
        message,
        code=ErrorCodeEnum.MODEL_NOT_FOUND,
        status_code=HTTPStatus.NOT_FOUND,
    )


def _ambiguous_model(requested_model: str) -> ValidationException:
    return ValidationException(
        (
            f"image model identifier is ambiguous: {requested_model}; "
            "use the YAML model_id or provider_model to disambiguate"
        ),
        code=ErrorCodeEnum.VALIDATION_ERROR,
        status_code=HTTPStatus.BAD_REQUEST,
    )


def _describe_non_public_catalog_row(row: ModelCatalogRecord) -> str:
    """One-line reason explaining why ``row`` would not surface publicly.

    The capability surface enforces four predicates on top of the
    repository's ``status='active'`` filter:

    * ``visibility == 'public'``
    * ``status == 'active'`` (already enforced by the repository but
      restated for defence in depth — the diagnostic should still
      explain it if the predicate later relaxes there)
    * ``display_name`` is non-empty
    * ``(provider, provider_model_name)`` is populated

    Any predicate failure gets surfaced as a comma-joined reason; if
    every predicate passes the caller is told the registry config is
    missing (rather than the row being silently broken).
    """
    reasons: list[str] = []
    if str(row.visibility) != PUBLIC_CATALOG_VISIBILITY:
        reasons.append(f"visibility={row.visibility!r}")
    if str(row.status) != PUBLIC_CATALOG_STATUS_ACTIVE:
        reasons.append(f"status={row.status!r}")
    if not row.display_name:
        reasons.append("display_name is empty")
    if row.provider is None or row.provider_model_name is None:
        reasons.append("provider routing fields missing")
    if not reasons:
        reasons.append("registry YAML config missing")
    locator = (
        f"catalog uuid={row.uuid} "
        f"({row.provider or '<none>'}/{row.provider_model_name or '<none>'})"
    )
    return f"{locator} -> {', '.join(reasons)}"


def _diagnose_missing_public_match(
    *,
    requested_model: str,
    registry_provider: str | None,
    registry_provider_model: str | None,
    active_catalog_rows: Sequence[ModelCatalogRecord],
) -> ValidationException:
    """Walk every active catalog row to explain a missing public hit.

    Three branches:

    * The registry resolved the request to a ``(provider, provider_model_name)``
      pair, but the matching catalog row is not on the public surface
      (typically ``visibility='internal'`` from the seeded fixtures).
      The diagnostic reports the catalog uuid and the failing
      predicate so an operator can fix it via
      ``PATCH /v1/model-catalog/{uuid}``.
    * The registry did not resolve the request but a catalog row
      shares the requested ``display_name`` / ``provider_model_name``
      / ``model_id``. The diagnostic surfaces the same reason set so
      the caller knows the catalog has the model under another shape.
    * Nothing matches at all → return the reasonless 404 so the
      response does not leak operational hints to anonymous probing.
    """
    candidates: list[ModelCatalogRecord] = []
    for row in active_catalog_rows:
        if (
            registry_provider
            and registry_provider_model
            and row.provider == registry_provider
            and row.provider_model_name == registry_provider_model
        ):
            candidates.append(row)
            continue
        if (
            row.display_name == requested_model
            or row.provider_model_name == requested_model
            or row.model_id == requested_model
        ):
            candidates.append(row)

    if not candidates:
        return _model_not_found(requested_model)

    reasons = "; ".join(_describe_non_public_catalog_row(row) for row in candidates)
    return _model_not_found(
        requested_model,
        reason=(
            f"public catalog binding missing or non-public: {reasons}. "
            "Operators can adjust visibility / display_name via "
            "PATCH /v1/model-catalog/{catalog_uuid}."
        ),
    )


def _build_registry_indexes(
    configs: Iterable[ImageModelConfig],
) -> tuple[
    dict[str, ImageModelConfig],
    dict[CatalogIndexKey, ImageModelConfig],
]:
    """Materialise both registry lookup tables in one pass.

    * ``by_model_id`` keys on the YAML ``model_id`` slug; the
      direct-match path uses this when the caller already speaks the
      YAML id.
    * ``by_provider_model`` keys on ``(provider, provider_model_name)``;
      the indirect-match path uses this so the resolver does not have
      to assume ``catalog.model_id`` and YAML ``model_id`` agree.
    """
    by_model_id: dict[str, ImageModelConfig] = {}
    by_provider_model: dict[CatalogIndexKey, ImageModelConfig] = {}
    for config in configs:
        by_model_id[config.model_id] = config
        by_provider_model[catalog_index_key(config.provider.value, config.provider_model_name)] = (
            config
        )
    return by_model_id, by_provider_model


def _resolve_capability_model(
    *,
    requested_model: str,
    catalog_index: dict[CatalogIndexKey, ModelCatalogRecord],
    active_catalog_rows: Sequence[ModelCatalogRecord],
    registry_by_model_id: dict[str, ImageModelConfig],
    registry_by_provider_model: dict[CatalogIndexKey, ImageModelConfig],
) -> tuple[ImageModelConfig, ModelCatalogRecord]:
    """Resolve a request identifier to the matching (config, catalog) pair.

    Matching precedence:

    1. Direct registry lookup by YAML ``model_id``. Found models must
       also have a public catalog row (active + display_name +
       visibility=public). When the registry resolves the slug but the
       matching catalog row is not on the public surface, the
       diagnostic 404 names the catalog uuid and the failing predicate
       so operators can flip ``visibility`` / ``display_name`` instead
       of guessing why the model is hidden.
    2. Catalog row whose ``display_name`` equals ``requested_model``.
    3. Catalog row whose ``provider_model_name`` equals
       ``requested_model``.

    Ambiguity across rules 2/3 raises ``VALIDATION_ERROR``. Misses
    raise ``MODEL_NOT_FOUND``; when ``active_catalog_rows`` contains
    a non-public row that would match, the 404 is enriched via
    :func:`_diagnose_missing_public_match` so the caller learns
    whether the row exists but is internal / hidden / missing a
    display name.
    """
    direct_config = registry_by_model_id.get(requested_model)
    if direct_config is not None:
        key = catalog_index_key(
            direct_config.provider.value,
            direct_config.provider_model_name,
        )
        catalog = catalog_index.get(key)
        if catalog is None:
            raise _diagnose_missing_public_match(
                requested_model=requested_model,
                registry_provider=direct_config.provider.value,
                registry_provider_model=direct_config.provider_model_name,
                active_catalog_rows=active_catalog_rows,
            )
        return direct_config, catalog

    matches: dict[str, ModelCatalogRecord] = {}
    for row in catalog_index.values():
        if row.display_name == requested_model or row.provider_model_name == requested_model:
            matches[row.uuid] = row

    if not matches:
        raise _diagnose_missing_public_match(
            requested_model=requested_model,
            registry_provider=None,
            registry_provider_model=None,
            active_catalog_rows=active_catalog_rows,
        )
    if len(matches) > 1:
        raise _ambiguous_model(requested_model)

    catalog = next(iter(matches.values()))
    assert catalog.provider is not None and catalog.provider_model_name is not None, (
        "public catalog index must contain (provider, provider_model_name) pairs"
    )
    config = registry_by_provider_model.get(
        catalog_index_key(catalog.provider, catalog.provider_model_name)
    )
    if config is None:
        raise _model_not_found(
            requested_model,
            reason=(
                f"catalog uuid={catalog.uuid} ({catalog.provider}/"
                f"{catalog.provider_model_name}) -> registry YAML config missing"
            ),
        )
    return config, catalog


# ---------------------------------------------------------------------------
# Application service
# ---------------------------------------------------------------------------


class ImageCapabilityApplicationService:
    """Read-path application service for the image capability surface.

    The service composes the registry + catalog + pricing repositories
    behind one fan-in entry point so the FastAPI router stays free of
    repository imports. Returns frozen DTOs documented in
    :mod:`app.application.dto.image_capability`; the router is the
    sole site that knows how to project DTOs into the Pydantic
    response schemas.
    """

    def __init__(
        self,
        *,
        registry: ImageModelRegistryService,
        catalog_repository: ModelCatalogRepository,
        pricing_repository: PricingRepository,
    ) -> None:
        self._registry = registry
        self._catalog_repository = catalog_repository
        self._pricing_repository = pricing_repository

    async def list_summary(self) -> tuple[ImageCapabilitySummaryDTO, ...]:
        """Return the lightweight capability list (one item per public model)."""
        catalog_index, pricing_index = await self._load_catalog_and_pricing_index()
        configs = await self._registry.list_available_models()

        items: list[ImageCapabilitySummaryDTO] = []
        for config in configs:
            key = catalog_index_key(
                config.provider.value,
                config.provider_model_name,
            )
            catalog = catalog_index.get(key)
            if catalog is None:
                continue
            items.append(
                self._project_summary(config=config, catalog=catalog, pricing_index=pricing_index)
            )

        items.sort(key=lambda item: item.model_id)
        return tuple(items)

    async def list_full(self) -> tuple[ImageCapabilityDetailDTO, ...]:
        """Return the full-detail capability list (heavy YAML payload)."""
        catalog_index, pricing_index = await self._load_catalog_and_pricing_index()
        configs = await self._registry.list_available_models()

        items: list[ImageCapabilityDetailDTO] = []
        for config in configs:
            key = catalog_index_key(
                config.provider.value,
                config.provider_model_name,
            )
            catalog = catalog_index.get(key)
            if catalog is None:
                continue
            items.append(
                self._project_detail(config=config, catalog=catalog, pricing_index=pricing_index)
            )

        items.sort(key=lambda item: item.model_id)
        return tuple(items)

    async def get_detail(self, requested_model: str) -> ImageCapabilityDetailDTO:
        """Resolve and return the detail DTO for a single model.

        ``requested_model`` accepts the YAML ``model_id`` slug, the
        ``provider_model`` identifier, or the catalog
        ``display_name``. Unknown / ambiguous identifiers raise
        :class:`ValidationException` with the documented error code +
        HTTP status.
        """
        catalog_rows = await self._catalog_repository.list_active_by_domain(
            domain=PUBLIC_IMAGE_DOMAIN
        )
        catalog_index = build_public_catalog_index(catalog_rows)
        configs = await self._registry.list_available_models()
        by_model_id, by_provider_model = _build_registry_indexes(configs)

        config, catalog = _resolve_capability_model(
            requested_model=requested_model,
            catalog_index=catalog_index,
            active_catalog_rows=catalog_rows,
            registry_by_model_id=by_model_id,
            registry_by_provider_model=by_provider_model,
        )

        pricing_index: dict[int, PricingRecord] = {}
        if catalog.pricing_id is not None:
            single = await self._pricing_repository.get_by_id(catalog.pricing_id)
            if single is not None:
                pricing_index[single.id] = single

        return self._project_detail(
            config=config,
            catalog=catalog,
            pricing_index=pricing_index,
        )

    async def _load_catalog_and_pricing_index(
        self,
    ) -> tuple[
        dict[CatalogIndexKey, ModelCatalogRecord],
        dict[int, PricingRecord],
    ]:
        catalog_rows = await self._catalog_repository.list_active_by_domain(
            domain=PUBLIC_IMAGE_DOMAIN
        )
        catalog_index = build_public_catalog_index(catalog_rows)
        pricing_index = await load_pricing_index(
            pricing_repository=self._pricing_repository,
            catalog_rows=catalog_index.values(),
        )
        return catalog_index, pricing_index

    @staticmethod
    def _project_summary(
        *,
        config: ImageModelConfig,
        catalog: ModelCatalogRecord,
        pricing_index: dict[int, PricingRecord],
    ) -> ImageCapabilitySummaryDTO:
        assert catalog.display_name, "public catalog index must filter rows without display_name"
        return ImageCapabilitySummaryDTO(
            model_id=catalog.display_name,
            provider=config.provider.value,
            provider_model=config.provider_model_name,
            capabilities=_capabilities_to_tuple(config),
            size_constraints=(
                dict(config.size_constraints) if config.size_constraints is not None else None
            ),
            constraints=(dict(config.constraints) if config.constraints is not None else None),
            pricing=build_pricing_summary_dto(catalog, pricing_index),
        )

    @staticmethod
    def _project_detail(
        *,
        config: ImageModelConfig,
        catalog: ModelCatalogRecord,
        pricing_index: dict[int, PricingRecord],
    ) -> ImageCapabilityDetailDTO:
        assert catalog.display_name, "public catalog index must filter rows without display_name"
        return ImageCapabilityDetailDTO(
            model_id=catalog.display_name,
            provider=config.provider.value,
            provider_model=config.provider_model_name,
            domain=PUBLIC_IMAGE_DOMAIN,
            capabilities=_capabilities_to_tuple(config),
            default_params=dict(config.default_params),
            size_constraints=(
                dict(config.size_constraints) if config.size_constraints is not None else None
            ),
            constraints=(dict(config.constraints) if config.constraints is not None else None),
            pricing=build_pricing_summary_dto(catalog, pricing_index),
            notes=config.notes,
        )


__all__ = [
    "CatalogIndexKey",
    "ImageCapabilityApplicationService",
    "build_pricing_summary_dto",
    "build_public_catalog_index",
    "catalog_index_key",
    "load_pricing_index",
]
