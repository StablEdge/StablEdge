"""Video generation routes of the Me core (§11.4 three).

Submit, task detail, cancel, models, status and the capability routes are
the server route functions (:mod:`app.api.v1.video`) mounted again; their
identity, registry and service dependencies are replaced in
:func:`app.lite.app_factory.create_lite_app`. Models, status and capability
answer for the callable models of ``config.yaml``. The Seedance webhook, the
admin ``model_endpoints`` route and ``provider_models`` (server catalogue)
are not mounted: the core polls in process and offers catalogue rows per
type in ``provider-types``.
"""

from __future__ import annotations

from fastapi import APIRouter, status

from stabledge_mh.api.schemas.response.video import (
    ConfiguredVideoModelsResponse,
    VideoCapabilityDetailListResponse,
    VideoCapabilityDetailResponse,
    VideoCapabilityListResponse,
    VideoStatusResponse,
    VideoTaskCancelResponse,
    VideoTaskDetailResponse,
    VideoTaskSubmitResponse,
)
from stabledge_mh.api.v1 import video as server_video
from stabledge_mh.config.constants import (
    VIDEO_CAPABILITY_ALL_ROUTE,
    VIDEO_CAPABILITY_DETAIL_ROUTE,
    VIDEO_CAPABILITY_ROUTE,
    VIDEO_GENERATION_TASK_ROUTE,
    VIDEO_GENERATIONS_ROUTE,
    VIDEO_MODELS_ROUTE,
    VIDEO_STATUS_ROUTE,
    VIDEO_TASK_CANCEL_ROUTE,
)

_PREFIX = "/v1"

router = APIRouter(tags=["video"])

router.add_api_route(
    _PREFIX + VIDEO_GENERATIONS_ROUTE,
    server_video.submit_video_generation_task,
    methods=["POST"],
    response_model=VideoTaskSubmitResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
router.add_api_route(
    _PREFIX + VIDEO_GENERATION_TASK_ROUTE,
    server_video.get_video_task_detail,
    methods=["GET"],
    response_model=VideoTaskDetailResponse,
)
router.add_api_route(
    _PREFIX + VIDEO_TASK_CANCEL_ROUTE,
    server_video.cancel_video_task,
    methods=["POST"],
    response_model=VideoTaskCancelResponse,
)
router.add_api_route(
    _PREFIX + VIDEO_STATUS_ROUTE,
    server_video.video_domain_health,
    methods=["GET"],
    response_model=VideoStatusResponse,
)
router.add_api_route(
    _PREFIX + VIDEO_MODELS_ROUTE,
    server_video.list_configured_video_models,
    methods=["GET"],
    response_model=ConfiguredVideoModelsResponse,
)
# ``/capability/all`` before ``/capability/detail/{model}`` as on the server.
router.add_api_route(
    _PREFIX + VIDEO_CAPABILITY_ROUTE,
    server_video.list_video_capabilities,
    methods=["GET"],
    response_model=VideoCapabilityListResponse,
)
router.add_api_route(
    _PREFIX + VIDEO_CAPABILITY_ALL_ROUTE,
    server_video.list_video_capabilities_full_detail,
    methods=["GET"],
    response_model=VideoCapabilityDetailListResponse,
)
router.add_api_route(
    _PREFIX + VIDEO_CAPABILITY_DETAIL_ROUTE,
    server_video.get_video_capability_detail,
    methods=["GET"],
    response_model=VideoCapabilityDetailResponse,
)

__all__ = ["router"]
