"""Speech recognition routes of the Me core (§11 Q10).

Submit, task detail, cancel and list are the server route functions
(:mod:`app.api.v1.asr`) mounted again; their identity, form and service
dependencies are replaced in :func:`app.lite.app_factory.create_lite_app`.
``GET /v1/asr/models`` and ``GET /v1/asr/is_running`` are local: the model
list adds the fields the desktop needs to offer speech input, the probe
looks at ``config.yaml`` instead of the server's ``funasr`` row. The
server's ``provider_models`` (YAML catalogue) and ``model_endpoints``
(SQL rows) have no counterpart and are not mounted.

``GET /v1/asr/models`` keeps every field of the server response and adds:

* top level: ``enabled`` (some voice model is callable), ``reason``
  (``NO_VOICE_MODEL`` when not), ``modes`` (union of the models' modes),
  ``default_model`` (used when a submit names no model: the first callable
  model in ``config.yaml``), ``max_upload_bytes`` (audio file limit);
* per model: ``modes`` (submit routes: ``text`` / ``text-spk`` /
  ``text-spk-time``), ``provider_id`` and ``provider_type`` (the
  ``providers[]`` entry); ``provider`` stays the engine as on the server.
"""

from __future__ import annotations

import inspect
from typing import Any

from fastapi import APIRouter, Request
from pydantic import Field

from stabledge_mh.api.schemas.request.asr import AsrRecognitionForm, asr_recognition_form
from stabledge_mh.api.schemas.response.asr import (
    AsrConfiguredModelOptionResponse,
    AsrConfiguredModelsResponse,
    AsrServiceStatusResponse,
    AsrTaskCancelResponse,
    AsrTaskListResponse,
    AsrTaskResponse,
    AsrTaskSubmitResponse,
)
from stabledge_mh.api.v1 import asr as server_asr
from stabledge_mh.api.v1._asr_task_projection import models_to_configured_response, status_to_response
from stabledge_mh.api.v1._asr_upload_guard import AsrUploadLimitRoute
from stabledge_mh.config.asr_constants import (
    ASR_IS_RUNNING_ROUTE,
    ASR_MODELS_ROUTE,
    ASR_TASK_CANCEL_ROUTE,
    ASR_TASK_DETAIL_ROUTE,
    ASR_TASK_LIST_ROUTE,
    ASR_TEXT_ROUTE,
    ASR_TEXT_SPK_ROUTE,
    ASR_TEXT_SPK_TIME_ROUTE,
)
from stabledge_mh.domain.models.asr_model import ASR_CAPABILITY_TASK_TYPES
from stabledge_mh.domain.models.asr_task import AsrServiceStatus
from stabledge_mh.lite.asr_models import VoiceModelBinding
from stabledge_mh.lite.asr_runtime import LiteAsr
from stabledge_mh.lite.voice_types import CAPABILITY_ORDER

ASR_REASON_NO_VOICE_MODEL = "NO_VOICE_MODEL"
_PREFIX = "/v1"


class LiteAsrModelOption(AsrConfiguredModelOptionResponse):
    modes: list[str] = Field(default_factory=list)
    provider_id: str
    provider_type: str


class LiteAsrModelsResponse(AsrConfiguredModelsResponse):
    models: list[LiteAsrModelOption] = Field(default_factory=list)  # type: ignore[assignment]
    enabled: bool
    reason: str | None = None
    modes: list[str] = Field(default_factory=list)
    default_model: str | None = None
    max_upload_bytes: int


def lite_asr(request: Request) -> LiteAsr:
    return request.app.state.lite_asr  # type: ignore[no-any-return]


_FORM_SIGNATURE = inspect.signature(asr_recognition_form, eval_str=True)


def lite_recognition_form(request: Request, **fields: Any) -> AsrRecognitionForm:
    """The server form dependency; a submit without ``model`` gets ``default_model``.

    Overrides :func:`asr_recognition_form` with the same form fields (its
    signature is copied below), so the request schema does not fork. With no
    callable model the field stays empty and the submit answers 404 as on
    the server.
    """
    form = asr_recognition_form(**fields)
    if form.model is None:
        default = lite_asr(request).registry.default_model_id()
        if default is not None:
            form = form.model_copy(update={"model": default})
    return form


lite_recognition_form.__signature__ = _FORM_SIGNATURE.replace(  # type: ignore[attr-defined]
    parameters=[
        inspect.Parameter("request", inspect.Parameter.POSITIONAL_OR_KEYWORD, annotation=Request),
        *_FORM_SIGNATURE.parameters.values(),
    ]
)


def models_response(
    bindings: list[VoiceModelBinding], max_upload_bytes: int
) -> LiteAsrModelsResponse:
    """Server fields for every callable model, in file order, plus the Me fields."""
    base = models_to_configured_response(binding.config for binding in bindings)
    options = {option.model: option for option in base.models}
    models = [
        LiteAsrModelOption(
            **options[binding.entry.model_id].model_dump(),
            modes=binding.modes,
            provider_id=binding.provider.id,
            provider_type=binding.provider.type,
        )
        for binding in bindings
    ]
    served = {mode for binding in bindings for mode in binding.modes}
    canonical = (ASR_CAPABILITY_TASK_TYPES[item].value for item in CAPABILITY_ORDER)
    return LiteAsrModelsResponse(
        models=models,
        providers=base.providers,
        enabled=bool(bindings),
        reason=None if bindings else ASR_REASON_NO_VOICE_MODEL,
        modes=[mode for mode in canonical if mode in served],
        default_model=bindings[0].entry.model_id if bindings else None,
        max_upload_bytes=max_upload_bytes,
    )


router = APIRouter(tags=["asr"], route_class=AsrUploadLimitRoute)


@router.get(_PREFIX + ASR_MODELS_ROUTE, response_model=LiteAsrModelsResponse)
async def list_asr_models(request: Request) -> LiteAsrModelsResponse:
    asr = lite_asr(request)
    return models_response(asr.registry.bindings(), asr.max_upload_bytes)


@router.get(_PREFIX + ASR_IS_RUNNING_ROUTE, response_model=AsrServiceStatusResponse)
async def is_running(request: Request) -> AsrServiceStatusResponse:
    status: AsrServiceStatus = await lite_asr(request).service_status()
    return status_to_response(status)


# The list route goes before the ``{task_id}`` route so ``list`` is never read as an id.
router.add_api_route(
    _PREFIX + ASR_TASK_LIST_ROUTE,
    server_asr.list_tasks,
    methods=["GET"],
    response_model=AsrTaskListResponse,
)
router.add_api_route(
    _PREFIX + ASR_TASK_DETAIL_ROUTE,
    server_asr.get_task_status,
    methods=["GET"],
    response_model=AsrTaskResponse,
)
router.add_api_route(
    _PREFIX + ASR_TASK_CANCEL_ROUTE,
    server_asr.cancel_task,
    methods=["POST"],
    response_model=AsrTaskCancelResponse,
)
for _route, _endpoint in (
    (ASR_TEXT_ROUTE, server_asr.text),
    (ASR_TEXT_SPK_ROUTE, server_asr.text_spk),
    (ASR_TEXT_SPK_TIME_ROUTE, server_asr.text_spk_time),
):
    router.add_api_route(
        _PREFIX + _route, _endpoint, methods=["POST"], response_model=AsrTaskSubmitResponse
    )


__all__ = [
    "ASR_REASON_NO_VOICE_MODEL",
    "LiteAsrModelsResponse",
    "lite_asr",
    "lite_recognition_form",
    "models_response",
    "router",
]
