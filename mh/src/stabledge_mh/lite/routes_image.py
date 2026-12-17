"""Image model routes of the Me core (§11.4 three).

``GET /v1/image/status`` and ``GET /v1/image/models`` are the server route
functions (:mod:`app.api.v1.image`) mounted again; the capability routes are
the server capability router, mounted whole. Their registry, catalogue and
capability dependencies are replaced in
:func:`app.lite.app_factory.create_lite_app` (:mod:`app.lite.image_catalog`).
``POST /v1/image/vision`` is not mounted: images are read through the three
LLM interfaces.
"""

from __future__ import annotations

from fastapi import APIRouter

from stabledge_mh.api.schemas.response import ConfiguredImageModelsResponse, ImageStatusResponse
from stabledge_mh.api.v1 import image as server_image
from stabledge_mh.config.constants import IMAGE_MODELS_ROUTE, IMAGE_STATUS_ROUTE

_PREFIX = "/v1"

router = APIRouter(tags=["image"])

router.add_api_route(
    _PREFIX + IMAGE_STATUS_ROUTE,
    server_image.image_domain_health,
    methods=["GET"],
    response_model=ImageStatusResponse,
)
router.add_api_route(
    _PREFIX + IMAGE_MODELS_ROUTE,
    server_image.list_configured_image_models,
    methods=["GET"],
    response_model=ConfiguredImageModelsResponse,
)

__all__ = ["router"]
