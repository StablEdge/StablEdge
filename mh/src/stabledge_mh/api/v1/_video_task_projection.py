"""Projection helpers for the video task HTTP API."""

from __future__ import annotations

from stabledge_mh.api.dependencies import BillingIdentity
from stabledge_mh.api.schemas.request.video import VideoGenerationRequest
from stabledge_mh.api.schemas.response.video import (
    ConfiguredVideoModelOptionResponse,
    ConfiguredVideoModelsResponse,
    VideoCapabilityDetailListResponse,
    VideoCapabilityDetailResponse,
    VideoCapabilityListResponse,
    VideoCapabilitySummaryItemResponse,
    VideoModelEndpointResponse,
    VideoProviderModelGroupResponse,
    VideoProviderModelOptionResponse,
    VideoProviderModelsResponse,
    VideoProviderOptionResponse,
    VideoTaskCancelResponse,
    VideoTaskDetailResponse,
    VideoTaskSubmitResponse,
)
from stabledge_mh.application.commands.video_generation_create_command import (
    VideoGenerationCreateCommand,
)
from stabledge_mh.application.dto.video_task import VideoTaskCancelResultDTO
from stabledge_mh.config.constants import ENDPOINT_VIDEO_GENERATION, SECRET_MASK_SEPARATOR
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.domain.models.video_model_config import VideoModelConfig
from stabledge_mh.repo.multimedia_model_repository import MultimediaModelRecord


def command_from_request(
    *,
    request: VideoGenerationRequest,
    billing_identity: BillingIdentity,
    trace_id: str,
    request_id: str,
    idempotency_key: str | None,
) -> VideoGenerationCreateCommand:
    """Build the application command from the API request schema."""
    return VideoGenerationCreateCommand(
        trace_id=trace_id,
        request_id=request_id,
        model_id=request.model,
        content=[part.to_command_part() for part in request.content],
        billing_identity=billing_identity,
        ratio=request.ratio,
        duration=request.duration,
        resolution=request.resolution,
        generate_audio=request.generate_audio,
        watermark=request.watermark,
        return_last_frame=request.return_last_frame,
        priority=request.priority,
        safety_identifier=request.safety_identifier,
        extra=dict(request.extra),
        user=request.user,
        idempotency_key=idempotency_key,
    )


def task_to_submit_response(task: VideoGenerationTask) -> VideoTaskSubmitResponse:
    return VideoTaskSubmitResponse(
        task_id=task.task_id,
        status=task.status.value,
        trace_id=task.trace_id,
        request_id=task.request_id,
        model_id=task.model_id,
        provider=task.provider,
        provider_model_name=task.provider_model_name,
        provider_task_id=task.provider_task_id,
        queued_at_ms=task.queued_at_ms,
        submitted_at_ms=task.submitted_at_ms,
    )


def task_to_detail_response(task: VideoGenerationTask) -> VideoTaskDetailResponse:
    return VideoTaskDetailResponse(
        task_id=task.task_id,
        status=task.status.value,
        trace_id=task.trace_id,
        request_id=task.request_id,
        model_id=task.model_id,
        provider=task.provider,
        provider_model_name=task.provider_model_name,
        provider_task_id=task.provider_task_id,
        request=dict(task.request_snapshot),
        result=(dict(task.result_snapshot) if task.result_snapshot is not None else None),
        usage=(dict(task.raw_usage) if task.raw_usage is not None else None),
        error_code=task.error_code,
        error_message=task.error_message,
        http_status_code=task.http_status_code,
        queued_at_ms=task.queued_at_ms,
        submitted_at_ms=task.submitted_at_ms,
        started_at_ms=task.started_at_ms,
        finished_at_ms=task.finished_at_ms,
        gmt_create_ms=task.gmt_create_ms,
        gmt_modified_ms=task.gmt_modified_ms,
    )


def cancel_dto_to_response(dto: VideoTaskCancelResultDTO) -> VideoTaskCancelResponse:
    return VideoTaskCancelResponse(
        task_id=dto.task_id,
        status=dto.status.value,
        cancel_requested=dto.cancel_requested,
    )


def models_to_configured_response(
    models: list[VideoModelConfig],
) -> ConfiguredVideoModelsResponse:
    sorted_models = sorted(
        models,
        key=lambda model: (model.provider, model.model_id, model.provider_model_name),
    )
    provider_map: dict[str, list[str]] = {}
    for model in sorted_models:
        provider_map.setdefault(model.provider, [])
        if model.model_id not in provider_map[model.provider]:
            provider_map[model.provider].append(model.model_id)
    return ConfiguredVideoModelsResponse(
        models=[
            ConfiguredVideoModelOptionResponse(
                model=model.model_id,
                provider=model.provider,
                provider_model=model.provider_model_name,
                uuid=model.uuid,
                timeout_seconds=model.timeout_seconds,
                capabilities=sorted(model.capabilities),
                default_params=dict(model.default_params),
                constraints=(dict(model.constraints) if model.constraints is not None else None),
                notes=model.notes,
            )
            for model in sorted_models
        ],
        providers=[
            VideoProviderOptionResponse(provider=provider, models=sorted(model_ids))
            for provider, model_ids in sorted(provider_map.items())
        ],
    )


def models_to_provider_models_response(
    models: list[VideoModelConfig],
) -> VideoProviderModelsResponse:
    sorted_models = sorted(
        models,
        key=lambda model: (model.provider, model.model_id, model.provider_model_name),
    )
    options = [_model_to_provider_option(model) for model in sorted_models]
    grouped: dict[str, list[VideoProviderModelOptionResponse]] = {}
    for option in options:
        grouped.setdefault(option.provider, []).append(option)
    return VideoProviderModelsResponse(
        providers=[
            VideoProviderModelGroupResponse(
                provider=provider,
                models=sorted(provider_models, key=lambda item: item.model_id),
            )
            for provider, provider_models in sorted(grouped.items())
        ],
        models=options,
    )


def models_to_capability_list_response(
    models: list[VideoModelConfig],
) -> VideoCapabilityListResponse:
    return VideoCapabilityListResponse(
        models=[
            VideoCapabilitySummaryItemResponse(
                model_id=model.model_id,
                provider=model.provider,
                provider_model=model.provider_model_name,
                capabilities=sorted(model.capabilities),
            )
            for model in sorted(
                models,
                key=lambda item: (item.provider, item.model_id, item.provider_model_name),
            )
        ]
    )


def models_to_capability_detail_list_response(
    models: list[VideoModelConfig],
) -> VideoCapabilityDetailListResponse:
    return VideoCapabilityDetailListResponse(
        models=[
            model_to_capability_detail_response(model)
            for model in sorted(
                models,
                key=lambda item: (item.provider, item.model_id, item.provider_model_name),
            )
        ]
    )


def model_to_capability_detail_response(
    model: VideoModelConfig,
) -> VideoCapabilityDetailResponse:
    return VideoCapabilityDetailResponse(
        model_id=model.model_id,
        provider=model.provider,
        provider_model=model.provider_model_name,
        domain="video",
        capabilities=sorted(model.capabilities),
        default_params=dict(model.default_params),
        constraints=(dict(model.constraints) if model.constraints is not None else None),
        notes=model.notes,
    )


def endpoint_row_to_response(row: MultimediaModelRecord) -> VideoModelEndpointResponse:
    return VideoModelEndpointResponse(
        id=row.id,
        uuid=row.uuid,
        domain=row.domain,
        model_id=row.model_id,
        provider=row.provider,
        provider_model_name=row.provider_model_name,
        endpoint_kind=row.endpoint_kind,
        base_url=row.base_url,
        api_key_ciphertext_masked=_mask_secret(row.api_key_ciphertext or ""),
        auth_kind=row.auth_kind,
        priority=row.priority,
        weight=row.weight,
        max_concurrency=row.max_concurrency,
        rpm_limit=row.rpm_limit,
        status=row.status,
        circuit_state=row.circuit_state,
        extra_config=dict(row.extra_config),
    )


def _model_to_provider_option(model: VideoModelConfig) -> VideoProviderModelOptionResponse:
    return VideoProviderModelOptionResponse(
        model_id=model.model_id,
        provider=model.provider,
        provider_model_name=model.provider_model_name,
        capabilities=sorted(model.capabilities),
        endpoint_kinds=[ENDPOINT_VIDEO_GENERATION],
        timeout_seconds=model.timeout_seconds,
        uuid=model.uuid,
        default_params=dict(model.default_params),
        constraints=(dict(model.constraints) if model.constraints is not None else None),
        notes=model.notes,
    )


def _mask_secret(secret: str) -> str:
    if not secret:
        return ""
    if len(secret) <= 8:
        return "*" * len(secret)
    return f"{secret[:4]}{SECRET_MASK_SEPARATOR}{secret[-4:]}"


__all__ = [
    "cancel_dto_to_response",
    "command_from_request",
    "endpoint_row_to_response",
    "model_to_capability_detail_response",
    "models_to_capability_detail_list_response",
    "models_to_capability_list_response",
    "models_to_configured_response",
    "models_to_provider_models_response",
    "task_to_detail_response",
    "task_to_submit_response",
]
