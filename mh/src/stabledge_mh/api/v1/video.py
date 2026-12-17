"""Asynchronous video generation HTTP API."""

from __future__ import annotations

import hashlib
import hmac
import uuid as _uuid_module
from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, Body, Depends, Header, Request, status

from stabledge_mh.api.auth.admin_token import require_admin_token
from stabledge_mh.api.dependencies import BillingIdentity, get_billing_identity
from stabledge_mh.api.dependencies.video_repositories import get_video_multimedia_model_repository
from stabledge_mh.api.dependencies.video_runtime import (
    get_video_generation_application_service,
    get_video_model_registry_service,
    get_video_task_application_service,
)
from stabledge_mh.api.schemas.request.video import VideoGenerationRequest, VideoModelEndpointUpsertRequest
from stabledge_mh.api.schemas.response.video import (
    ConfiguredVideoModelsResponse,
    VideoCapabilityDetailListResponse,
    VideoCapabilityDetailResponse,
    VideoCapabilityListResponse,
    VideoModelEndpointResponse,
    VideoProviderModelsResponse,
    VideoStatusResponse,
    VideoTaskCancelResponse,
    VideoTaskDetailResponse,
    VideoTaskSubmitResponse,
)
from stabledge_mh.api.v1._video_task_projection import (
    cancel_dto_to_response,
    command_from_request,
    endpoint_row_to_response,
    model_to_capability_detail_response,
    models_to_capability_detail_list_response,
    models_to_capability_list_response,
    models_to_configured_response,
    models_to_provider_models_response,
    task_to_detail_response,
    task_to_submit_response,
)
from stabledge_mh.application.services.video_generation_service import (
    VideoGenerationApplicationService,
)
from stabledge_mh.application.services.video_task_application_service import (
    VideoTaskApplicationService,
)
from stabledge_mh.config.constants import (
    HEALTH_STATUS_OK,
    VIDEO_CAPABILITY_ALL_ROUTE,
    VIDEO_CAPABILITY_DETAIL_ROUTE,
    VIDEO_CAPABILITY_ROUTE,
    VIDEO_DOMAIN_HEALTH_MESSAGE,
    VIDEO_GENERATION_TASK_ROUTE,
    VIDEO_GENERATIONS_ROUTE,
    VIDEO_MODEL_ENDPOINTS_ROUTE,
    VIDEO_MODELS_ROUTE,
    VIDEO_PROVIDER_MODELS_ROUTE,
    VIDEO_SEEDANCE_WEBHOOK_ROUTE,
    VIDEO_STATUS_ROUTE,
    VIDEO_TASK_CANCEL_ROUTE,
    VIDEO_TASK_IDEMPOTENCY_HEADER,
    VIDEO_TASK_IDEMPOTENCY_KEY_MAX_LENGTH,
)
from stabledge_mh.config.settings import get_settings
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.infra.logging.trace import new_request_id, new_trace_id
from stabledge_mh.providers.video.seedance.video_task_response_parser import parse_task_result
from stabledge_mh.repo.multimedia_model_repository import (
    MultimediaModelRepository,
    MultimediaModelUpsertCommand,
)
from stabledge_mh.services.video_model_registry_service import VideoModelRegistryService

router = APIRouter(tags=["video"])


@dataclass(frozen=True, slots=True)
class SeedanceWebhookAuthConfig:
    """Optional authentication settings for Seedance task callbacks."""

    token: str | None = None
    signature_secret: str | None = None


def get_seedance_webhook_auth_config() -> SeedanceWebhookAuthConfig:
    settings = get_settings()
    return SeedanceWebhookAuthConfig(
        token=getattr(settings, "video_seedance_webhook_token", None),
        signature_secret=getattr(
            settings,
            "video_seedance_webhook_signature_secret",
            None,
        ),
    )


def _resolve_trace_ids(http_request: Request) -> tuple[str, str]:
    trace_id = getattr(http_request.state, "trace_id", None) or new_trace_id()
    request_id = getattr(http_request.state, "request_id", None) or new_request_id()
    return trace_id, request_id


def _parse_idempotency_header(raw: str | None) -> str | None:
    if raw is None:
        return None
    stripped = raw.strip()
    if not stripped:
        raise ValidationException(
            f"header {VIDEO_TASK_IDEMPOTENCY_HEADER} must be non-empty when supplied",
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if len(stripped) > VIDEO_TASK_IDEMPOTENCY_KEY_MAX_LENGTH:
        raise ValidationException(
            f"header {VIDEO_TASK_IDEMPOTENCY_HEADER} exceeds maximum length "
            f"of {VIDEO_TASK_IDEMPOTENCY_KEY_MAX_LENGTH} characters",
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return stripped


def _validate_seedance_webhook_auth(
    *,
    http_request: Request,
    raw_body: bytes,
    auth_config: SeedanceWebhookAuthConfig,
) -> None:
    if auth_config.token is not None and auth_config.token.strip():
        configured_token = auth_config.token.strip()
        supplied_token = (http_request.headers.get("X-Seedance-Webhook-Token") or "").strip()
        authorization = (http_request.headers.get("Authorization") or "").strip()
        if authorization.lower().startswith("bearer "):
            supplied_token = authorization[7:].strip()
        if not hmac.compare_digest(supplied_token, configured_token):
            raise ValidationException(
                "Seedance video webhook token is invalid",
                code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
                status_code=status.HTTP_401_UNAUTHORIZED,
            )

    if auth_config.signature_secret is not None and auth_config.signature_secret.strip():
        configured_secret = auth_config.signature_secret.strip().encode("utf-8")
        supplied_signature = (
            http_request.headers.get("X-Seedance-Webhook-Signature") or ""
        ).strip()
        if supplied_signature.startswith("sha256="):
            supplied_signature = supplied_signature.removeprefix("sha256=").strip()
        expected_signature = hmac.new(
            configured_secret,
            raw_body,
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(supplied_signature, expected_signature):
            raise ValidationException(
                "Seedance video webhook signature is invalid",
                code=ErrorCodeEnum.PROVIDER_AUTH_FAILED,
                status_code=status.HTTP_401_UNAUTHORIZED,
            )


@router.get(VIDEO_STATUS_ROUTE, response_model=VideoStatusResponse)
async def video_domain_health(
    registry: VideoModelRegistryService = Depends(get_video_model_registry_service),
) -> VideoStatusResponse:
    """Video-domain health probe for registry loading."""
    models = await registry.list_available_models()
    return VideoStatusResponse(
        status=HEALTH_STATUS_OK,
        message=VIDEO_DOMAIN_HEALTH_MESSAGE,
        model_count=len(models),
    )


@router.get(VIDEO_MODELS_ROUTE, response_model=ConfiguredVideoModelsResponse)
async def list_configured_video_models(
    registry: VideoModelRegistryService = Depends(get_video_model_registry_service),
) -> ConfiguredVideoModelsResponse:
    """Return SQL-configured video models available for task submission."""
    models = await registry.list_available_models()
    return models_to_configured_response(models)


@router.get(VIDEO_PROVIDER_MODELS_ROUTE, response_model=VideoProviderModelsResponse)
async def list_video_provider_models(
    registry: VideoModelRegistryService = Depends(get_video_model_registry_service),
) -> VideoProviderModelsResponse:
    """Return the YAML/registry video provider catalog for endpoint setup."""
    models = await registry.list_provider_models()
    return models_to_provider_models_response(models)


@router.post(
    VIDEO_MODEL_ENDPOINTS_ROUTE,
    response_model=VideoModelEndpointResponse,
    dependencies=[Depends(require_admin_token)],
)
async def upsert_video_model_endpoint(
    body: VideoModelEndpointUpsertRequest,
    repository: MultimediaModelRepository = Depends(get_video_multimedia_model_repository),
) -> VideoModelEndpointResponse:
    """Create or update one video runtime credential pool row."""
    target_uuid = await _resolve_target_uuid_for_upsert(body=body, repository=repository)
    row = await repository.upsert(
        MultimediaModelUpsertCommand(
            uuid=target_uuid,
            domain=body.domain,
            model_id=body.model_id,
            provider=body.provider,
            provider_model_name=body.provider_model_name,
            endpoint_kind=body.endpoint_kind,
            base_url=body.base_url,
            api_key_ciphertext=body.api_key_ciphertext,
            auth_kind=body.auth_kind,
            priority=body.priority,
            weight=body.weight,
            max_concurrency=body.max_concurrency,
            rpm_limit=body.rpm_limit,
            status=body.status,
            extra_config=dict(body.extra_config),
        )
    )
    return endpoint_row_to_response(row)


@router.get(VIDEO_CAPABILITY_ROUTE, response_model=VideoCapabilityListResponse)
async def list_video_capabilities(
    registry: VideoModelRegistryService = Depends(get_video_model_registry_service),
) -> VideoCapabilityListResponse:
    """Return a lightweight video capability list from the provider catalog."""
    models = await registry.list_provider_models()
    return models_to_capability_list_response(models)


@router.get(VIDEO_CAPABILITY_ALL_ROUTE, response_model=VideoCapabilityDetailListResponse)
async def list_video_capabilities_full_detail(
    registry: VideoModelRegistryService = Depends(get_video_model_registry_service),
) -> VideoCapabilityDetailListResponse:
    """Return full video capability details for every provider catalog model."""
    models = await registry.list_provider_models()
    return models_to_capability_detail_list_response(models)


@router.get(VIDEO_CAPABILITY_DETAIL_ROUTE, response_model=VideoCapabilityDetailResponse)
async def get_video_capability_detail(
    model: str,
    registry: VideoModelRegistryService = Depends(get_video_model_registry_service),
) -> VideoCapabilityDetailResponse:
    """Return full video capability detail for one model slug or provider model."""
    models = await registry.list_provider_models()
    matches = [
        item
        for item in models
        if model in {item.model_id, item.provider_model_name}
    ]
    if not matches:
        raise ValidationException(
            f"video capability model not found: {model}",
            code=ErrorCodeEnum.MODEL_NOT_FOUND,
            status_code=status.HTTP_404_NOT_FOUND,
        )
    if len(matches) > 1:
        raise ValidationException(
            f"video capability model identifier is ambiguous: {model}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return model_to_capability_detail_response(matches[0])


@router.post(
    VIDEO_GENERATIONS_ROUTE,
    response_model=VideoTaskSubmitResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def submit_video_generation_task(
    http_request: Request,
    request: VideoGenerationRequest,
    billing_identity: BillingIdentity = Depends(get_billing_identity),
    idempotency_key: str | None = Header(default=None, alias=VIDEO_TASK_IDEMPOTENCY_HEADER),
    service: VideoGenerationApplicationService = Depends(
        get_video_generation_application_service
    ),
) -> VideoTaskSubmitResponse:
    """Submit a long-running video generation task."""
    trace_id, request_id = _resolve_trace_ids(http_request)
    task = await service.submit(
        command_from_request(
            request=request,
            billing_identity=billing_identity,
            trace_id=trace_id,
            request_id=request_id,
            idempotency_key=_parse_idempotency_header(idempotency_key),
        )
    )
    return task_to_submit_response(task)


@router.get(VIDEO_GENERATION_TASK_ROUTE, response_model=VideoTaskDetailResponse)
async def get_video_task_detail(
    task_id: str,
    billing_identity: BillingIdentity = Depends(get_billing_identity),
    service: VideoTaskApplicationService = Depends(get_video_task_application_service),
) -> VideoTaskDetailResponse:
    """Return local video task state, refreshing upstream when unfinished."""
    task = await service.get_detail(task_id=task_id, billing_identity=billing_identity)
    return task_to_detail_response(task)


@router.post(VIDEO_TASK_CANCEL_ROUTE, response_model=VideoTaskCancelResponse)
async def cancel_video_task(
    task_id: str,
    _body: dict | None = Body(default=None),
    billing_identity: BillingIdentity = Depends(get_billing_identity),
    service: VideoTaskApplicationService = Depends(get_video_task_application_service),
) -> VideoTaskCancelResponse:
    """Request cancellation of a non-terminal video task."""
    del _body
    dto = await service.request_cancel(task_id=task_id, billing_identity=billing_identity)
    return cancel_dto_to_response(dto)


@router.post(VIDEO_SEEDANCE_WEBHOOK_ROUTE, status_code=status.HTTP_202_ACCEPTED)
async def handle_seedance_video_webhook(
    http_request: Request,
    payload: dict[str, Any],
    auth_config: SeedanceWebhookAuthConfig = Depends(get_seedance_webhook_auth_config),
    service: VideoTaskApplicationService = Depends(get_video_task_application_service),
) -> dict[str, Any]:
    """Accept a Seedance-shaped task callback when an upstream webhook is wired."""

    _validate_seedance_webhook_auth(
        http_request=http_request,
        raw_body=await http_request.body(),
        auth_config=auth_config,
    )

    raw_task_id = payload.get("id") or payload.get("task_id")
    if not isinstance(raw_task_id, str) or not raw_task_id.strip():
        raise ValidationException(
            "Seedance video webhook requires id or task_id",
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    provider_task_id = raw_task_id.strip()
    provider_model = str(payload.get("model") or "")
    result = parse_task_result(
        body=payload,
        provider_model=provider_model,
        provider_task_id=provider_task_id,
    )
    outcome = await service.apply_provider_result_with_outcome(
        provider_task_id=provider_task_id,
        result=result,
    )
    task = outcome.task
    return {
        "accepted": True,
        "provider_task_id": provider_task_id,
        "updated": outcome.applied,
        "ignored_reason": outcome.ignored_reason,
        "status": task.status.value if task is not None else None,
    }


async def _resolve_target_uuid_for_upsert(
    *,
    body: VideoModelEndpointUpsertRequest,
    repository: MultimediaModelRepository,
) -> str:
    if body.uuid is None:
        return str(_uuid_module.uuid4())
    existing = await repository.get_by_uuid(body.uuid)
    if existing is None:
        raise ValidationException(
            f"video model endpoint uuid not found: {body.uuid}",
            code=ErrorCodeEnum.MODEL_NOT_FOUND,
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return existing.uuid


__all__ = [
    "SeedanceWebhookAuthConfig",
    "get_seedance_webhook_auth_config",
    "router",
]
