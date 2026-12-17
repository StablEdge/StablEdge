"""Projection between ASR HTTP schemas and ASR domain / command objects."""

from __future__ import annotations

from collections.abc import Iterable
from decimal import Decimal

from stabledge_mh.api.schemas.request.asr import AsrModelEndpointUpsertRequest, AsrRecognitionForm
from stabledge_mh.api.schemas.response.asr import (
    AsrConfiguredModelOptionResponse,
    AsrConfiguredModelsResponse,
    AsrDialogueResultResponse,
    AsrModelConstraintsResponse,
    AsrModelEndpointResponse,
    AsrModelFeaturesResponse,
    AsrProviderModelGroupResponse,
    AsrProviderModelOptionResponse,
    AsrProviderModelsResponse,
    AsrProviderOptionResponse,
    AsrSentenceResponse,
    AsrSentencesResultResponse,
    AsrServiceStatusResponse,
    AsrTaskCancelResponse,
    AsrTaskListResponse,
    AsrTaskPricingResponse,
    AsrTaskResponse,
    AsrTaskResultResponse,
    AsrTaskStatsResponse,
    AsrTaskSubmitResponse,
    AsrTaskUsageResponse,
    AsrTextResultResponse,
)
from stabledge_mh.application.commands.asr_task_submit_command import AsrTaskSubmitCommand
from stabledge_mh.config.asr_constants import (
    ASR_AMOUNT_QUANTUM,
    ASR_DEFAULT_MODEL_ID,
    ASR_MS_PER_SECOND,
    ASR_SECONDS_DECIMALS,
    ASR_TASK_CANCELLED_MESSAGE,
)
from stabledge_mh.config.constants import SECRET_MASK_SEPARATOR
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.models.asr_model import (
    AsrModelConfig,
    AsrModelConstraints,
    AsrModelFeatures,
    AsrModelSpec,
)
from stabledge_mh.domain.models.asr_task import (
    AsrAudioUpload,
    AsrDialogueResult,
    AsrRecognitionOptions,
    AsrSentence,
    AsrServiceStatus,
    AsrTask,
    AsrTaskListing,
    AsrTaskPricing,
    AsrTaskResult,
    AsrTaskUsage,
    AsrTextResult,
)
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.repo.multimedia_model_repository import (
    MultimediaModelRecord,
    MultimediaModelUpsertCommand,
)

# Keys of this length or shorter are masked entirely (same rule as the video domain).
_MASK_FULL_MAX_LENGTH = 8
_MASK_KEEP_CHARS = 4
# Request field whose absence on an update keeps the stored key.
_API_KEY_FIELD = "api_key_ciphertext"
_AMOUNT_QUANTUM = Decimal(ASR_AMOUNT_QUANTUM)
_SECONDS_DECIMALS = 3


def submit_command_from_form(
    *,
    task_type: AsrTaskTypeEnum,
    form: AsrRecognitionForm,
    audio_file: AsrAudioUpload | None,
    audio_url: str | None,
    billing_identity: BillingIdentity,
    trace_id: str,
    request_id: str,
) -> AsrTaskSubmitCommand:
    """Build the application command for one recognition route."""
    options = AsrRecognitionOptions(
        language=form.language,
        batch_size_s=form.batch_size_s,
        merge_length_s=form.merge_length_s,
        merge_vad=form.merge_vad,
        use_itn=form.use_itn,
    )
    return AsrTaskSubmitCommand(
        task_type=task_type,
        options=options,
        audio_file=audio_file,
        audio_url=audio_url,
        billing_identity=billing_identity,
        trace_id=trace_id,
        request_id=request_id,
        model_id=form.model or ASR_DEFAULT_MODEL_ID,
    )


def _seconds(milliseconds: int | None) -> float | None:
    """``1050`` -> ``1.05`` (3 decimals, exact for whole milliseconds)."""
    if milliseconds is None:
        return None
    return round(milliseconds / ASR_MS_PER_SECOND, ASR_SECONDS_DECIMALS)


def _sentence_to_response(item: AsrSentence) -> AsrSentenceResponse:
    return AsrSentenceResponse(
        index=item.index,
        speaker=item.speaker,
        text=item.text,
        start=item.start,
        end=item.end,
        start_ms=item.start_ms,
        end_ms=item.end_ms,
        start_s=_seconds(item.start_ms),
        end_s=_seconds(item.end_ms),
    )


def _result_to_response(result: AsrTaskResult | None) -> AsrTaskResultResponse | None:
    """Caller-visible result; the server-side ``audio_path`` is never exposed."""
    if result is None:
        return None
    if isinstance(result, AsrTextResult):
        return AsrTextResultResponse(text=result.text)
    if isinstance(result, AsrDialogueResult):
        return AsrDialogueResultResponse(dialogue=list(result.dialogue))
    sentences = [_sentence_to_response(item) for item in result.sentences]
    return AsrSentencesResultResponse(sentences=sentences)


def _amount_text(amount: Decimal) -> str:
    """Fixed 8-decimal string, the same for fresh and stored (``NUMERIC``) values."""
    return format(amount.quantize(_AMOUNT_QUANTUM), "f")


def _usage_to_response(usage: AsrTaskUsage | None) -> AsrTaskUsageResponse | None:
    if usage is None:
        return None
    seconds = usage.audio_seconds
    return AsrTaskUsageResponse(
        audio_seconds=None if seconds is None else round(seconds, _SECONDS_DECIMALS),
        reused=usage.reused_from_task_id is not None,
    )


def _pricing_to_response(pricing: AsrTaskPricing) -> AsrTaskPricingResponse:
    """Caller view of the price; rule ids and reasons stay internal."""
    list_amount = pricing.list_amount
    return AsrTaskPricingResponse(
        list_amount=None if list_amount is None else _amount_text(list_amount),
        amount=_amount_text(pricing.amount),
        currency=None if list_amount is None else pricing.currency,
        waived=pricing.waived,
    )


def task_to_submit_response(task: AsrTask) -> AsrTaskSubmitResponse:
    """``{task_id, status}`` acknowledgement."""
    return AsrTaskSubmitResponse(task_id=task.task_id, status=task.status.value)


def task_to_response(task: AsrTask) -> AsrTaskResponse:
    """Full task record."""
    return AsrTaskResponse(
        task_id=task.task_id,
        task_type=task.task_type.value,
        model=task.model_id,
        status=task.status.value,
        created_at=task.created_at,
        result=_result_to_response(task.result),
        error=task.error,
        updated_at=task.updated_at,
        usage=_usage_to_response(task.usage),
        pricing=None if task.usage is None else _pricing_to_response(task.usage.pricing),
    )


def listing_to_response(listing: AsrTaskListing) -> AsrTaskListResponse:
    """Task list with original ``total`` / ``stats`` / ``max_workers`` fields."""
    stats = listing.stats
    return AsrTaskListResponse(
        total=len(listing.tasks),
        stats=AsrTaskStatsResponse(
            pending=stats.pending,
            processing=stats.processing,
            completed=stats.completed,
            failed=stats.failed,
        ),
        max_workers=listing.max_workers,
        tasks=[task_to_response(task) for task in listing.tasks],
    )


def task_to_cancel_response(task: AsrTask) -> AsrTaskCancelResponse:
    """Cancel acknowledgement."""
    return AsrTaskCancelResponse(
        task_id=task.task_id, status=task.status.value, message=ASR_TASK_CANCELLED_MESSAGE
    )


def status_to_response(service_status: AsrServiceStatus) -> AsrServiceStatusResponse:
    """Upstream liveness payload."""
    return AsrServiceStatusResponse(
        status=service_status.status,
        model_loaded=service_status.model_loaded,
        model=service_status.model,
        device=service_status.device,
    )


def _constraints_to_response(
    constraints: AsrModelConstraints,
) -> AsrModelConstraintsResponse | None:
    """YAML-shaped limits (``formats`` without dots); ``None`` when none declared."""
    if constraints.is_empty:
        return None
    formats = constraints.formats
    return AsrModelConstraintsResponse(
        max_file_size_mb=constraints.max_file_size_mb,
        max_duration_seconds=constraints.max_duration_seconds,
        formats=None if formats is None else sorted(item.lstrip(".") for item in formats),
    )


def _features_to_response(features: AsrModelFeatures) -> AsrModelFeaturesResponse:
    return AsrModelFeaturesResponse(
        diarization=features.diarization,
        segment_timestamps=features.segment_timestamps,
    )


def _spec_to_option(spec: AsrModelSpec) -> AsrProviderModelOptionResponse:
    return AsrProviderModelOptionResponse(
        model_id=spec.model_id,
        provider=spec.provider.value,
        provider_model_name=spec.provider_model,
        capabilities=list(spec.capabilities),
        features=_features_to_response(spec.features),
        default_params=dict(spec.default_params),
        constraints=_constraints_to_response(spec.constraints),
        notes=spec.notes,
    )


def specs_to_provider_models_response(specs: Iterable[AsrModelSpec]) -> AsrProviderModelsResponse:
    """YAML catalog, flat and grouped by provider (both sorted)."""
    options = sorted(
        (_spec_to_option(spec) for spec in specs),
        key=lambda option: (option.provider, option.model_id),
    )
    grouped: dict[str, list[AsrProviderModelOptionResponse]] = {}
    for option in options:
        grouped.setdefault(option.provider, []).append(option)
    return AsrProviderModelsResponse(
        providers=[
            AsrProviderModelGroupResponse(provider=provider, models=models)
            for provider, models in sorted(grouped.items())
        ],
        models=options,
    )


def models_to_configured_response(
    models: Iterable[AsrModelConfig],
) -> AsrConfiguredModelsResponse:
    """Callable models without addresses or keys, plus model ids per provider."""
    ordered = sorted(models, key=lambda model: (model.provider.value, model.model_id))
    grouped: dict[str, list[str]] = {}
    for model in ordered:
        grouped.setdefault(model.provider.value, []).append(model.model_id)
    return AsrConfiguredModelsResponse(
        models=[
            AsrConfiguredModelOptionResponse(
                model=model.model_id,
                provider=model.provider.value,
                provider_model=model.provider_model,
                timeout_seconds=model.timeout_seconds,
                capabilities=list(model.spec.capabilities),
                features=_features_to_response(model.spec.features),
                constraints=_constraints_to_response(model.constraints),
                notes=model.spec.notes,
            )
            for model in ordered
        ],
        providers=[
            AsrProviderOptionResponse(provider=provider, models=model_ids)
            for provider, model_ids in sorted(grouped.items())
        ],
    )


def mask_secret(secret: str | None) -> str:
    """Masked key: empty stays empty, short keys become stars, else first/last 4."""
    if not secret:
        return ""
    if len(secret) <= _MASK_FULL_MAX_LENGTH:
        return "*" * len(secret)
    return f"{secret[:_MASK_KEEP_CHARS]}{SECRET_MASK_SEPARATOR}{secret[-_MASK_KEEP_CHARS:]}"


def _api_key_to_store(
    body: AsrModelEndpointUpsertRequest, existing: MultimediaModelRecord | None
) -> str | None:
    """Body key; on an update without the field, the row's current key."""
    if existing is not None and _API_KEY_FIELD not in body.model_fields_set:
        return existing.api_key_ciphertext
    return body.api_key_ciphertext


def endpoint_upsert_command(
    body: AsrModelEndpointUpsertRequest,
    *,
    target_uuid: str,
    existing: MultimediaModelRecord | None,
) -> MultimediaModelUpsertCommand:
    """Repository command for one validated endpoint body.

    Every field comes from the body (defaults included) except the key, which
    an update keeps unless ``api_key_ciphertext`` is sent (``null`` clears it).

    :param existing: the row being updated, ``None`` for an insert.
    """
    return MultimediaModelUpsertCommand(
        uuid=target_uuid,
        domain=body.domain,
        model_id=body.model_id,
        provider=body.provider,
        provider_model_name=body.provider_model_name,
        endpoint_kind=body.endpoint_kind,
        base_url=body.base_url,
        api_key_ciphertext=_api_key_to_store(body, existing),
        auth_kind=body.auth_kind,
        priority=body.priority,
        weight=body.weight,
        max_concurrency=body.max_concurrency,
        rpm_limit=body.rpm_limit,
        status=body.status,
        extra_config=dict(body.extra_config),
    )


def endpoint_row_to_response(row: MultimediaModelRecord) -> AsrModelEndpointResponse:
    """Row view with the key masked."""
    return AsrModelEndpointResponse(
        id=row.id,
        uuid=row.uuid,
        domain=row.domain,
        model_id=row.model_id,
        provider=row.provider,
        provider_model_name=row.provider_model_name,
        endpoint_kind=row.endpoint_kind,
        base_url=row.base_url,
        api_key_ciphertext_masked=mask_secret(row.api_key_ciphertext),
        auth_kind=row.auth_kind,
        priority=row.priority,
        weight=row.weight,
        max_concurrency=row.max_concurrency,
        rpm_limit=row.rpm_limit,
        status=row.status,
        circuit_state=row.circuit_state,
        extra_config=dict(row.extra_config),
    )


__all__ = [
    "endpoint_row_to_response",
    "endpoint_upsert_command",
    "listing_to_response",
    "mask_secret",
    "models_to_configured_response",
    "specs_to_provider_models_response",
    "status_to_response",
    "submit_command_from_form",
    "task_to_cancel_response",
    "task_to_response",
    "task_to_submit_response",
]
