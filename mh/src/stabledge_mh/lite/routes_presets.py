"""Provider presets and model discovery of the Me core (model page data structure v0.2).

* ``GET  /v1/config/provider-presets``  built-in presets, texts by ``Accept-Language``;
* ``POST /v1/config/model-discovery``   fetch a provider's model list (draft or saved).

Both need the config token (``/v1/config`` prefix, :mod:`app.lite.guard`).
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from stabledge_mh.lite.config_resources import invalid
from stabledge_mh.lite.config_schemas import resolve_locale
from stabledge_mh.lite.constants import HEADER_CONTENT_LANGUAGE, LITE_CONFIG_PREFIX
from stabledge_mh.lite.model_discovery import ModelDiscoverer, draft_target, saved_target
from stabledge_mh.lite.provider_presets import preset_catalog, presets_body
from stabledge_mh.lite.runtime import LiteRuntime, get_lite_runtime

router = APIRouter(prefix=LITE_CONFIG_PREFIX, tags=["lite-config"])

_ID_MAX = 64


def get_model_discoverer(request: Request) -> ModelDiscoverer:
    discoverer = getattr(request.app.state, "lite_discovery", None)
    if not isinstance(discoverer, ModelDiscoverer):  # pragma: no cover - wiring error
        raise RuntimeError("Me core model discovery is not attached to the app")
    return discoverer


class ModelDiscoveryRequest(BaseModel):
    """Either ``provider_id`` (saved) or ``preset_id`` (+ overrides) for a draft."""

    model_config = ConfigDict(extra="forbid")

    provider_id: str | None = Field(default=None, min_length=1, max_length=_ID_MAX)
    preset_id: str | None = Field(default=None, min_length=1, max_length=_ID_MAX)
    connection_id: str | None = Field(default=None, min_length=1, max_length=_ID_MAX)
    base_url: str | None = Field(default=None, max_length=500)
    auth_style: str | None = Field(default=None, max_length=32)
    key_ref: str | None = Field(default=None, min_length=1, max_length=220)


_DRAFT_ONLY = ("connection_id", "base_url", "auth_style", "key_ref")


@router.get("/provider-presets")
async def list_provider_presets(request: Request, response: Response) -> dict[str, Any]:
    locale = resolve_locale(request.headers.get("accept-language"))
    response.headers[HEADER_CONTENT_LANGUAGE] = locale
    return presets_body(preset_catalog(), locale)


@router.post("/model-discovery")
async def discover_models(
    body: ModelDiscoveryRequest,
    request: Request,
    response: Response,
    runtime: LiteRuntime = Depends(get_lite_runtime),
    discoverer: ModelDiscoverer = Depends(get_model_discoverer),
) -> dict[str, Any]:
    catalog = preset_catalog()
    if (body.provider_id is None) == (body.preset_id is None):
        raise invalid("", "give either 'provider_id' or 'preset_id'", "oneOf")
    config = runtime.config_store.refresh().config
    if body.provider_id is not None:
        given = [name for name in _DRAFT_ONLY if getattr(body, name) is not None]
        if given:
            raise invalid(
                f"/{given[0]}", "a saved provider uses its own settings", "additionalProperties"
            )
        target = saved_target(catalog, config, body.provider_id)
    else:
        assert body.preset_id is not None
        target = draft_target(
            catalog,
            preset_id=body.preset_id,
            connection_id=body.connection_id,
            base_url=body.base_url,
            auth_style=body.auth_style,
            key_ref=body.key_ref,
        )
    locale = resolve_locale(request.headers.get("accept-language"))
    response.headers[HEADER_CONTENT_LANGUAGE] = locale
    return await discoverer.run(
        target,
        catalog=catalog,
        config=config,
        locale=locale,
        trace_id=getattr(request.state, "trace_id", None),
    )


__all__ = ["ModelDiscoveryRequest", "get_model_discoverer", "router"]
