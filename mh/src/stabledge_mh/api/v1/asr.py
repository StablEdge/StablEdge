"""ASR (speech recognition) HTTP API.

Migrated from the standalone FunASR async service (``funasr_api1.py``).
Paths keep the original shape under the ``/v1`` prefix:

* ``GET  /v1/asr/is_running`` -- upstream FunASR liveness;
  ``busy`` while a FunASR task is recognizing.
* ``POST /v1/asr/text`` / ``/v1/asr/text-spk`` / ``/v1/asr/text-spk-time`` --
  multipart submit (``audio_file`` or ``audio_url``); returns ``task_id``.
* ``GET  /v1/asr/task/list`` -- caller company's tasks + stats.
* ``GET  /v1/asr/task/{task_id}`` -- task status and result.
* ``POST /v1/asr/task/cancel/{task_id}`` -- cancel a ``waiting`` task.
* ``GET  /v1/asr/provider_models`` -- ASR YAML catalog (endpoint setup).
* ``GET  /v1/asr/models`` -- models a submit may name right now.
* ``POST /v1/asr/model_endpoints`` -- add / update one ``multimedia_models``
  row (admin token).

Every route except the admin one requires the signed company scope claim
(:mod:`app.api.dependencies.asr_identity`, always ``enforce``); task routes
only expose tasks of the claim's company and also need ``X-User-UUID``
(attribution only). Orchestration lives in
:class:`AsrTaskApplicationService`. Requests declaring a body larger than
the audio limit are rejected with 413 before the upload is read
(:class:`AsrUploadLimitRoute`). Recognition routes take an optional
``model`` form field.
"""

from __future__ import annotations

import uuid as _uuid_module

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile, status

from stabledge_mh.api.auth.admin_token import require_admin_token
from stabledge_mh.api.dependencies.asr_identity import get_asr_caller_identity, get_asr_principal
from stabledge_mh.api.dependencies.asr_runtime import (
    get_asr_model_runtime,
    get_asr_task_application_service,
)
from stabledge_mh.api.dependencies.asr_runtime_model import AsrModelRuntime
from stabledge_mh.api.schemas.request.asr import (
    AsrModelEndpointUpsertRequest,
    AsrRecognitionForm,
    asr_recognition_form,
)
from stabledge_mh.api.schemas.response.asr import (
    AsrConfiguredModelsResponse,
    AsrModelEndpointResponse,
    AsrProviderModelsResponse,
    AsrServiceStatusResponse,
    AsrTaskCancelResponse,
    AsrTaskListResponse,
    AsrTaskResponse,
    AsrTaskSubmitResponse,
)
from stabledge_mh.api.v1._asr_task_projection import (
    endpoint_row_to_response,
    endpoint_upsert_command,
    listing_to_response,
    models_to_configured_response,
    specs_to_provider_models_response,
    status_to_response,
    submit_command_from_form,
    task_to_cancel_response,
    task_to_response,
    task_to_submit_response,
)
from stabledge_mh.api.v1._asr_upload_guard import AsrUploadLimitRoute
from stabledge_mh.application.services.asr_task_application_service import (
    AsrTaskApplicationService,
)
from stabledge_mh.config.asr_constants import (
    ASR_AUDIO_URL_MAX_LENGTH,
    ASR_ENDPOINT_ALLOWLIST_INVALID_MESSAGE,
    ASR_ENDPOINT_ALLOWLIST_UNSUPPORTED_MESSAGE,
    ASR_ENDPOINT_DOMAIN_INVALID_MESSAGE,
    ASR_ENDPOINT_KIND,
    ASR_ENDPOINT_KIND_INVALID_MESSAGE,
    ASR_ENDPOINT_MODEL_UNDECLARED_MESSAGE,
    ASR_ENDPOINT_NOT_FOUND_MESSAGE,
    ASR_ENDPOINT_PROVIDER_INVALID_MESSAGE,
    ASR_ENDPOINT_STATUS_INVALID_MESSAGE,
    ASR_ENDPOINT_STATUSES,
    ASR_EXTRA_CONFIG_ALLOWED_COMPANIES_KEY,
    ASR_IS_RUNNING_ROUTE,
    ASR_MODEL_DOMAIN,
    ASR_MODEL_ENDPOINTS_ROUTE,
    ASR_MODELS_ROUTE,
    ASR_PROVIDER_MODELS_ROUTE,
    ASR_TASK_CANCEL_ROUTE,
    ASR_TASK_DETAIL_ROUTE,
    ASR_TASK_LIST_DEFAULT_LIMIT,
    ASR_TASK_LIST_MAX_LIMIT,
    ASR_TASK_LIST_ROUTE,
    ASR_TEXT_ROUTE,
    ASR_TEXT_SPK_ROUTE,
    ASR_TEXT_SPK_TIME_ROUTE,
)
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.asr_model import AsrModelSpec
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.infra.logging.trace import new_request_id, new_trace_id
from stabledge_mh.repo.multimedia_model_repository import MultimediaModelRecord, MultimediaModelRepository
from stabledge_mh.services.sql_asr_model_registry_service import company_allowlist

router = APIRouter(tags=["asr"], route_class=AsrUploadLimitRoute)


def _invalid_endpoint(message: str) -> ValidationException:
    return ValidationException(
        message, code=ErrorCodeEnum.VALIDATION_ERROR, status_code=status.HTTP_400_BAD_REQUEST
    )


def _validate_endpoint_body(body: AsrModelEndpointUpsertRequest, runtime: AsrModelRuntime) -> None:
    """Only ``audio`` / ``asr_transcription`` rows of a YAML-declared model."""
    if body.domain != ASR_MODEL_DOMAIN:
        raise _invalid_endpoint(ASR_ENDPOINT_DOMAIN_INVALID_MESSAGE)
    if body.endpoint_kind != ASR_ENDPOINT_KIND:
        raise _invalid_endpoint(ASR_ENDPOINT_KIND_INVALID_MESSAGE)
    if body.status not in ASR_ENDPOINT_STATUSES:
        raise _invalid_endpoint(ASR_ENDPOINT_STATUS_INVALID_MESSAGE)
    if body.provider not in {provider.value for provider in runtime.adapter_router.providers}:
        raise _invalid_endpoint(
            ASR_ENDPOINT_PROVIDER_INVALID_MESSAGE.format(provider=body.provider)
        )
    spec = runtime.registry.find_spec(
        model_id=body.model_id,
        provider=body.provider,
        provider_model=body.provider_model_name,
    )
    if spec is None:
        raise _invalid_endpoint(
            ASR_ENDPOINT_MODEL_UNDECLARED_MESSAGE.format(
                model_id=body.model_id,
                provider=body.provider,
                provider_model_name=body.provider_model_name,
            )
        )
    _validate_company_allowlist(body, spec)


def _validate_company_allowlist(body: AsrModelEndpointUpsertRequest, spec: AsrModelSpec) -> None:
    """``extra_config.allowed_company_uuids``.

    Only models declaring ``requires_company_allowlist`` take it, and then as
    a list of company UUID strings. Leaving it out is valid: nobody may use
    the row until a list is written.
    """
    if ASR_EXTRA_CONFIG_ALLOWED_COMPANIES_KEY not in body.extra_config:
        return
    if not spec.requires_company_allowlist:
        raise _invalid_endpoint(
            ASR_ENDPOINT_ALLOWLIST_UNSUPPORTED_MESSAGE.format(model_id=body.model_id)
        )
    if company_allowlist(body.extra_config[ASR_EXTRA_CONFIG_ALLOWED_COMPANIES_KEY]) is None:
        raise _invalid_endpoint(ASR_ENDPOINT_ALLOWLIST_INVALID_MESSAGE)


async def _resolve_endpoint_target(
    body: AsrModelEndpointUpsertRequest, repository: MultimediaModelRepository
) -> tuple[str, MultimediaModelRecord | None]:
    """New uuid without ``body.uuid``; else the existing ``audio`` row or 404.

    Rows of other domains count as missing so this route never rewrites an
    image / video row.

    :return: the target uuid and the row being updated (``None`` for an insert).
    """
    if body.uuid is None:
        return str(_uuid_module.uuid4()), None
    existing = await repository.get_by_uuid(body.uuid)
    if existing is None or existing.domain != ASR_MODEL_DOMAIN:
        raise ValidationException(
            ASR_ENDPOINT_NOT_FOUND_MESSAGE.format(uuid=body.uuid),
            code=ErrorCodeEnum.MODEL_NOT_FOUND,
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return existing.uuid, existing


def _resolve_trace_ids(http_request: Request) -> tuple[str, str]:
    """Read trace / request ids from middleware state; fall back to new ids."""
    trace_id = getattr(http_request.state, "trace_id", None) or new_trace_id()
    request_id = getattr(http_request.state, "request_id", None) or new_request_id()
    return trace_id, request_id


async def _submit(
    *,
    task_type: AsrTaskTypeEnum,
    http_request: Request,
    audio_file: UploadFile | None,
    audio_url: str | None,
    form: AsrRecognitionForm,
    billing_identity: BillingIdentity,
    service: AsrTaskApplicationService,
) -> AsrTaskSubmitResponse:
    trace_id, request_id = _resolve_trace_ids(http_request)
    command = submit_command_from_form(
        task_type=task_type,
        form=form,
        audio_file=audio_file,
        audio_url=audio_url,
        billing_identity=billing_identity,
        trace_id=trace_id,
        request_id=request_id,
    )
    return task_to_submit_response(await service.submit(command))


@router.get(
    ASR_IS_RUNNING_ROUTE,
    response_model=AsrServiceStatusResponse,
    dependencies=[Depends(get_asr_principal)],
)
async def is_running(
    service: AsrTaskApplicationService = Depends(get_asr_task_application_service),
) -> AsrServiceStatusResponse:
    """Forward the upstream FunASR ``/is_running`` payload, or answer
    ``status="busy"`` without calling it while a FunASR task is recognizing."""
    return status_to_response(await service.get_service_status())


@router.get(ASR_TASK_LIST_ROUTE, response_model=AsrTaskListResponse)
async def list_tasks(
    status_filter: str | None = Query(default=None, alias="status"),
    limit: int = Query(default=ASR_TASK_LIST_DEFAULT_LIMIT, ge=1, le=ASR_TASK_LIST_MAX_LIMIT),
    billing_identity: BillingIdentity = Depends(get_asr_caller_identity),
    service: AsrTaskApplicationService = Depends(get_asr_task_application_service),
) -> AsrTaskListResponse:
    """List tasks (optional ``status`` filter, newest first, at most ``limit``)."""
    listing = await service.list_tasks(
        status=status_filter, limit=limit, billing_identity=billing_identity
    )
    return listing_to_response(listing)


@router.get(ASR_TASK_DETAIL_ROUTE, response_model=AsrTaskResponse)
async def get_task_status(
    task_id: str,
    billing_identity: BillingIdentity = Depends(get_asr_caller_identity),
    service: AsrTaskApplicationService = Depends(get_asr_task_application_service),
) -> AsrTaskResponse:
    """Return task status and result."""
    task = await service.get_task(task_id=task_id, billing_identity=billing_identity)
    return task_to_response(task)


@router.post(ASR_TASK_CANCEL_ROUTE, response_model=AsrTaskCancelResponse)
async def cancel_task(
    task_id: str,
    billing_identity: BillingIdentity = Depends(get_asr_caller_identity),
    service: AsrTaskApplicationService = Depends(get_asr_task_application_service),
) -> AsrTaskCancelResponse:
    """Cancel a task that is still ``waiting``."""
    task = await service.cancel_task(task_id=task_id, billing_identity=billing_identity)
    return task_to_cancel_response(task)


@router.get(
    ASR_PROVIDER_MODELS_ROUTE,
    response_model=AsrProviderModelsResponse,
    dependencies=[Depends(get_asr_principal)],
)
async def list_asr_provider_models(
    runtime: AsrModelRuntime = Depends(get_asr_model_runtime),
) -> AsrProviderModelsResponse:
    """Return the ASR YAML catalog for endpoint setup."""
    return specs_to_provider_models_response(runtime.registry.list_provider_models())


@router.get(
    ASR_MODELS_ROUTE,
    response_model=AsrConfiguredModelsResponse,
    dependencies=[Depends(get_asr_principal)],
)
async def list_asr_models(
    runtime: AsrModelRuntime = Depends(get_asr_model_runtime),
) -> AsrConfiguredModelsResponse:
    """Return the models a submit may name right now (no address or key)."""
    return models_to_configured_response(await runtime.registry.list_available_models())


@router.post(
    ASR_MODEL_ENDPOINTS_ROUTE,
    response_model=AsrModelEndpointResponse,
    dependencies=[Depends(require_admin_token)],
)
async def upsert_asr_model_endpoint(
    body: AsrModelEndpointUpsertRequest,
    runtime: AsrModelRuntime = Depends(get_asr_model_runtime),
) -> AsrModelEndpointResponse:
    """Add (no ``uuid``) or update one ASR ``multimedia_models`` row.

    An update without an ``api_key_ciphertext`` field keeps the row's key;
    an explicit ``null`` clears it.
    """
    _validate_endpoint_body(body, runtime)
    target_uuid, existing = await _resolve_endpoint_target(body, runtime.repository)
    row = await runtime.repository.upsert(
        endpoint_upsert_command(body, target_uuid=target_uuid, existing=existing)
    )
    return endpoint_row_to_response(row)


@router.post(ASR_TEXT_ROUTE, response_model=AsrTaskSubmitResponse)
async def text(
    http_request: Request,
    audio_file: UploadFile | None = File(None),
    audio_url: str | None = Form(None, max_length=ASR_AUDIO_URL_MAX_LENGTH),
    form: AsrRecognitionForm = Depends(asr_recognition_form),
    billing_identity: BillingIdentity = Depends(get_asr_caller_identity),
    service: AsrTaskApplicationService = Depends(get_asr_task_application_service),
) -> AsrTaskSubmitResponse:
    """Single-speaker recognition; returns the task id."""
    return await _submit(
        task_type=AsrTaskTypeEnum.TEXT,
        http_request=http_request,
        audio_file=audio_file,
        audio_url=audio_url,
        form=form,
        billing_identity=billing_identity,
        service=service,
    )


@router.post(ASR_TEXT_SPK_ROUTE, response_model=AsrTaskSubmitResponse)
async def text_spk(
    http_request: Request,
    audio_file: UploadFile | None = File(None),
    audio_url: str | None = Form(None, max_length=ASR_AUDIO_URL_MAX_LENGTH),
    form: AsrRecognitionForm = Depends(asr_recognition_form),
    billing_identity: BillingIdentity = Depends(get_asr_caller_identity),
    service: AsrTaskApplicationService = Depends(get_asr_task_application_service),
) -> AsrTaskSubmitResponse:
    """Multi-speaker recognition (dialogue lines); returns the task id."""
    return await _submit(
        task_type=AsrTaskTypeEnum.TEXT_SPK,
        http_request=http_request,
        audio_file=audio_file,
        audio_url=audio_url,
        form=form,
        billing_identity=billing_identity,
        service=service,
    )


@router.post(ASR_TEXT_SPK_TIME_ROUTE, response_model=AsrTaskSubmitResponse)
async def text_spk_time(
    http_request: Request,
    audio_file: UploadFile | None = File(None),
    audio_url: str | None = Form(None, max_length=ASR_AUDIO_URL_MAX_LENGTH),
    form: AsrRecognitionForm = Depends(asr_recognition_form),
    billing_identity: BillingIdentity = Depends(get_asr_caller_identity),
    service: AsrTaskApplicationService = Depends(get_asr_task_application_service),
) -> AsrTaskSubmitResponse:
    """Timestamped multi-speaker recognition; returns the task id."""
    return await _submit(
        task_type=AsrTaskTypeEnum.TEXT_SPK_TIME,
        http_request=http_request,
        audio_file=audio_file,
        audio_url=audio_url,
        form=form,
        billing_identity=billing_identity,
        service=service,
    )


__all__ = ["router"]
