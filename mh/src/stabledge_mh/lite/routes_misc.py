"""Health, shutdown, local file content and model listing routes of the Me core."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Response
from fastapi.responses import FileResponse

from stabledge_mh.api.schemas.response.llm_public_model import (
    LlmPublicModelBrand,
    LlmPublicModelCapabilities,
    LlmPublicModelPricing,
    LlmPublicModelResponse,
    LlmPublicModelsListResponse,
)
from stabledge_mh.domain.models.thinking_flags import ThinkingFlags, published_thinking_flags
from stabledge_mh.lite.capability_fields import entry_is_multimodal, entry_supports_chat
from stabledge_mh.lite.config_model import LiteConfig, LiteModelEntry
from stabledge_mh.lite.constants import (
    LITE_FILE_CONTENT_ROUTE_TEMPLATE,
    LITE_FILE_NOT_FOUND,
    LITE_FILE_ROUTE_TEMPLATE,
    LITE_HEALTH_ROUTE,
    LITE_PLUGIN_API_VERSION,
    MODALITY_IMAGE,
    MODALITY_LLM,
    MODALITY_VIDEO,
    MODALITY_VOICE,
)
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.file_store import UnsafeObjectKeyError
from stabledge_mh.lite.prompt_cache import provider_prompt_cache
from stabledge_mh.lite.provider_presets import preset_catalog, provider_controls
from stabledge_mh.lite.registry import (
    declared_image_input,
    declared_supports_tools,
    effective_base_url,
    runtime_spec_for_type,
    type_serves_modality,
)
from stabledge_mh.lite.runtime import LiteRuntime, get_lite_runtime
from stabledge_mh.services.cache_capability import cache_capability_for_model
from stabledge_mh.services.capability_data import brand_for_model, mh_can_turn_thinking_off
from stabledge_mh.services.prompt_cache_policy import (
    PromptCacheDeclaration,
    apply_prompt_cache_declaration,
)

router = APIRouter(tags=["lite"])

_HEALTH_OK = "ok"
_HEALTH_DEGRADED = "degraded"
_PRICING_STATUS_ACTIVE = "active"
_DEFAULT_REASONING_SURFACE = "none"
_OPENAI_LIST_OBJECT = "list"
_OPENAI_MODEL_OBJECT = "model"
# Modalities whose models are only listed when their provider type can serve them.
_TYPE_CHECKED_MODALITIES: frozenset[str] = frozenset(
    {MODALITY_LLM, MODALITY_VOICE, MODALITY_IMAGE, MODALITY_VIDEO}
)
# Thinking fields passed through as stored (``None`` = unknown); the shared
# capabilities squash them to bool (P-010 plan B, P-005d).
_THINKING_CAP_FIELDS: tuple[str, ...] = (
    "has_thinking",
    "supports_thinking_disabled",
    "thinking_forced",
    "default_thinking",
)
_CAPABILITIES = "capabilities"
_IMAGE_INPUT = "is_multimodal"
_SOURCE = "source"


@router.get(LITE_HEALTH_ROUTE)
async def lite_health(runtime: LiteRuntime = Depends(get_lite_runtime)) -> dict[str, Any]:
    """No token. Only version and ok / degraded; details are in ``/v1/config/status``."""
    healthy = runtime.config_store.snapshot().file_valid
    return {
        "status": _HEALTH_OK if healthy else _HEALTH_DEGRADED,
        "version": runtime.version,
        "plugin_api": LITE_PLUGIN_API_VERSION,
    }


@router.post("/v1/lite/shutdown")
async def lite_shutdown(runtime: LiteRuntime = Depends(get_lite_runtime)) -> dict[str, Any]:
    runtime.request_shutdown()
    return {"shutting_down": True}


@router.get(LITE_FILE_CONTENT_ROUTE_TEMPLATE)
async def file_content(
    file_id: str,
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> FileResponse:
    stored = await runtime.file_repository.get(file_id)
    if stored is None:
        raise LiteHttpError(404, LITE_FILE_NOT_FOUND, "file not found")
    try:
        path = runtime.file_storage.path_for(stored.rel_path)
    except UnsafeObjectKeyError as exc:
        raise LiteHttpError(404, LITE_FILE_NOT_FOUND, "file not found") from exc
    if not path.is_file():
        raise LiteHttpError(404, LITE_FILE_NOT_FOUND, "file content is gone")
    return FileResponse(
        path,
        media_type=stored.content_type or "application/octet-stream",
        filename=stored.filename,
        content_disposition_type="inline",
    )


@router.delete(LITE_FILE_ROUTE_TEMPLATE, status_code=204)
async def delete_file(
    file_id: str,
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> Response:
    """Call token. 204; an unknown or already deleted file is 404 ``FILE_NOT_FOUND``."""
    if not await runtime.file_repository.delete(file_id, runtime.file_storage):
        raise LiteHttpError(404, LITE_FILE_NOT_FOUND, "file not found")
    return Response(status_code=204)


def _enabled_llm_models(config: LiteConfig) -> list[tuple[int, LiteModelEntry, str]]:
    """``(sort_order, model, provider enum value)`` for callable LLM models."""
    result: list[tuple[int, LiteModelEntry, str]] = []
    for index, model in enumerate(config.models):
        if not model.enabled or model.modality != MODALITY_LLM:
            continue
        provider = config.provider(model.provider)
        if provider is None or not provider.enabled:
            continue
        spec = runtime_spec_for_type(provider.type)
        if spec is None:
            continue
        result.append((index, model, spec.provider.value))
    return result


def _enabled_models(config: LiteConfig) -> list[LiteModelEntry]:
    """Enabled models of every modality whose provider entry is enabled."""
    result: list[LiteModelEntry] = []
    for model in config.models:
        provider = config.provider(model.provider)
        if not model.enabled or provider is None or not provider.enabled:
            continue
        if model.modality in _TYPE_CHECKED_MODALITIES and not type_serves_modality(
            provider.type, model.modality
        ):
            continue
        result.append(model)
    return result


def _me_fields(config: LiteConfig, model: LiteModelEntry) -> dict[str, Any]:
    """Fields the Me core adds to the server item (core section Q4; additions only)."""
    provider = config.provider(model.provider)
    return {
        "max_output_tokens": model.config.get("max_output_tokens"),
        "description": model.description,
        "provider_id": model.provider,
        "provider_type": provider.type if provider is not None else None,
        "modality": model.modality,
        "thinking_caps": {name: model.config.get(name) for name in _THINKING_CAP_FIELDS},
    }


def _host_of(base_url: str | None) -> str | None:
    """``host[:port]`` of ``base_url`` (no scheme, path or user info); ``None`` if unknown."""
    if not base_url:
        return None
    netloc = urlsplit(base_url).netloc.rpartition("@")[2]
    return netloc or None


def _source(config: LiteConfig, model: LiteModelEntry) -> dict[str, Any] | None:
    """``capabilities.source`` (shared catalogue field, P-013 / P-015 alignment).

    Which provider instance serves the model and where its requests go, so two
    instances hosting the same upstream id can be told apart.
    """
    provider = config.provider(model.provider)
    if provider is None:
        return None
    return {
        "provider_id": provider.id,
        "provider_name": provider.name,
        "host": _host_of(effective_base_url(provider)),
    }


def _public_pricing(model: LiteModelEntry) -> LlmPublicModelPricing | None:
    pricing = model.pricing
    if pricing is None:
        return None
    prices = {key: str(value) for key, value in pricing.prices.items()}
    return LlmPublicModelPricing(
        pricing_mode=pricing.pricing_mode,
        currency=pricing.currency,
        status=_PRICING_STATUS_ACTIVE,
        price_per_million_input_tokens=prices.get("price_per_million_input_tokens"),
        price_per_million_output_tokens=prices.get("price_per_million_output_tokens"),
        price_per_million_thoughts_tokens=prices.get("price_per_million_thoughts_tokens"),
        price_per_million_cache_creation_input_tokens=prices.get(
            "price_per_million_cache_creation_input_tokens"
        ),
        price_per_million_cache_read_input_tokens=prices.get(
            "price_per_million_cache_read_input_tokens"
        ),
        price_per_million_cache_creation_1h_input_tokens=prices.get(
            "price_per_million_cache_creation_1h_input_tokens"
        ),
    )


def _switch_has_off(config: LiteConfig, model: LiteModelEntry) -> bool:
    """The entry's ``thinking_switch`` (same one the runtime uses) can write an off."""
    entry = config.provider(model.provider)
    if entry is None:
        return False
    switch = provider_controls(preset_catalog(), entry)[0]
    return switch is not None and switch.off is not None


def _provider_type(config: LiteConfig, model: LiteModelEntry) -> str:
    """Connection type of the entry's provider (capability-table key)."""
    entry = config.provider(model.provider)
    return entry.type if entry is not None else ""


def _public_model(
    sort_order: int,
    model: LiteModelEntry,
    provider: str,
    *,
    provider_type: str,
    switch_has_off: bool,
    prompt_cache: PromptCacheDeclaration | None = None,
) -> LlmPublicModelResponse:
    options = model.config
    provider_model_name = str(options["provider_model_name"])
    # The instance's declaration replaces the capability data's durations.
    cache = apply_prompt_cache_declaration(
        cache_capability_for_model(provider, provider_model_name), prompt_cache
    )
    efforts = [dict(item) for item in options.get("thinking_efforts") or []]
    default_effort = next((item for item in efforts if item.get("is_default")), None)
    temperature = options.get("temperature")
    # Same rule as the server catalogue; ``thinking_caps`` keeps the stored values.
    thinking = published_thinking_flags(
        ThinkingFlags(
            has_thinking=bool(options.get("has_thinking", False)),
            supports_thinking_disabled=bool(options.get("supports_thinking_disabled", False)),
            thinking_forced=bool(options.get("thinking_forced", False)),
            default_thinking=bool(options.get("default_thinking", False)),
        ),
        mh_can_turn_off=mh_can_turn_thinking_off(
            provider, provider_model_name, switch_has_off=switch_has_off
        ),
    )
    brand = brand_for_model(provider_model_name)
    return LlmPublicModelResponse(
        model_id=model.model_id,
        sort_order=sort_order,
        provider=provider,
        provider_model_name=provider_model_name,
        display_name=model.display_name or model.model_id,
        pricing=_public_pricing(model),
        capabilities=LlmPublicModelCapabilities(
            # The shared server DTO is boolean. _me_capabilities publishes the
            # actual tri-state declaration on both Lite views after serialization.
            is_multimodal=entry_is_multimodal(options) is not False,
            has_thinking=thinking.has_thinking,
            supports_thinking_disabled=thinking.supports_thinking_disabled,
            chat=entry_supports_chat(options),
            tools=declared_supports_tools(provider_type, options),
            thinking_forced=thinking.thinking_forced,
            default_thinking=thinking.default_thinking,
            reasoning_surface=str(options.get("reasoning_surface", _DEFAULT_REASONING_SURFACE)),
            context_window_tokens=options.get("context_window"),
            supports_temperature=bool(options.get("supports_temperature", True)),
            default_temperature=float(temperature) if temperature is not None else None,
            cache_mode=cache.cache_mode,
            supports_top_level_cache_control=cache.supports_top_level_cache_control,
            supports_block_cache_control=cache.supports_block_cache_control,
            supports_prompt_cache_key=cache.supports_prompt_cache_key,
            input_tokens_include_cache=cache.input_tokens_include_cache,
            prompt_cache_ttls=list(cache.prompt_cache_ttls),
            prompt_cache_ttl_default=cache.prompt_cache_ttl_default,
            brand=(
                LlmPublicModelBrand(id=brand.id, name=brand.name) if brand is not None else None
            ),
        ),
        thinking_efforts=efforts,
        thinking_effort=default_effort,
    )


@router.get("/v1/llm/public-models")
async def lite_public_models(
    runtime: LiteRuntime = Depends(get_lite_runtime),
) -> dict[str, Any]:
    """Server shape with Me fields and nullable image support, only on Lite."""
    return public_models_body(runtime.config_store.current)


def _me_capabilities(
    item: dict[str, Any], config: LiteConfig, model: LiteModelEntry
) -> dict[str, Any]:
    """Apply Lite-only fields to the serialized copy, never to the saved config."""
    capabilities: dict[str, Any] = item[_CAPABILITIES]
    capabilities[_SOURCE] = _source(config, model)
    capabilities[_IMAGE_INPUT] = declared_image_input(_provider_type(config, model), model.config)
    return capabilities


def public_models_body(config: LiteConfig) -> dict[str, Any]:
    """Body of ``/v1/llm/public-models`` for ``config`` (also used in-process)."""
    entries = _enabled_llm_models(config)
    body = LlmPublicModelsListResponse(
        items=[
            _public_model(
                order,
                model,
                provider,
                provider_type=_provider_type(config, model),
                switch_has_off=_switch_has_off(config, model),
                prompt_cache=provider_prompt_cache(config.provider(model.provider)),
            )
            for order, model, provider in entries
        ]
    ).model_dump(mode="json")
    for item, (_, model, _) in zip(body["items"], entries, strict=True):
        item.update(_me_fields(config, model))
        _me_capabilities(item, config, model)
    return body


def public_model_capabilities(config: LiteConfig, model: LiteModelEntry) -> dict[str, Any] | None:
    """``capabilities`` of ``model`` exactly as its ``/v1/llm/public-models`` item has it.

    Built the same way for any LLM entry whose provider type has a runtime row,
    so a disabled model (not in the list) still gets them. ``None`` otherwise.
    """
    if model.modality != MODALITY_LLM:
        return None
    provider = config.provider(model.provider)
    spec = runtime_spec_for_type(provider.type) if provider is not None else None
    if provider is None or spec is None:
        return None
    item = _public_model(
        0,
        model,
        spec.provider.value,
        provider_type=provider.type,
        switch_has_off=_switch_has_off(config, model),
        prompt_cache=provider_prompt_cache(provider),
    ).model_dump(mode="json")
    return _me_capabilities(item, config, model)


@router.get("/v1/models")
async def lite_openai_models(runtime: LiteRuntime = Depends(get_lite_runtime)) -> dict[str, Any]:
    """OpenAI-style list for third-party clients: every modality, each item with ``modality``."""
    config = runtime.config_store.current
    return {
        "object": _OPENAI_LIST_OBJECT,
        "data": [
            {
                "id": model.model_id,
                "object": _OPENAI_MODEL_OBJECT,
                "created": 0,
                "owned_by": model.provider,
                "modality": model.modality,
            }
            for model in _enabled_models(config)
        ],
    }


__all__ = ["public_model_capabilities", "public_models_body", "router"]
