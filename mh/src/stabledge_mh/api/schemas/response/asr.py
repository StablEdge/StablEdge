"""Response schemas for ``/v1/asr/*``; task shapes mirror the original FunASR service."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class AsrServiceStatusResponse(BaseModel):
    """``GET /v1/asr/is_running`` (forwarded from the upstream service; ``status``
    is ``busy`` while a FunASR task is recognizing)."""

    status: str
    model_loaded: bool
    model: str
    device: str


class AsrTaskSubmitResponse(BaseModel):
    """Recognition submission acknowledgement."""

    task_id: str
    status: str


class AsrSentenceResponse(BaseModel):
    """One sentence of a ``text-spk-time`` result.

    ``start`` / ``end`` keep the upstream display strings (original service
    shape). ``start_ms`` / ``end_ms`` are the exact times; ``start_s`` /
    ``end_s`` the same in seconds with 3 decimals, for display. All four are
    ``None`` when the upstream time is missing or for results stored earlier.
    """

    index: int
    speaker: str | None
    text: str
    start: str | None
    end: str | None
    start_ms: int | None = None
    end_ms: int | None = None
    start_s: float | None = None
    end_s: float | None = None


class AsrTextResultResponse(BaseModel):
    """``text`` task result (no ``audio_path``: it was a server-side path)."""

    text: str


class AsrDialogueResultResponse(BaseModel):
    """``text-spk`` task result."""

    dialogue: list[str]


class AsrSentencesResultResponse(BaseModel):
    """``text-spk-time`` task result."""

    sentences: list[AsrSentenceResponse]


AsrTaskResultResponse = (
    AsrTextResultResponse | AsrDialogueResultResponse | AsrSentencesResultResponse
)


class AsrTaskUsageResponse(BaseModel):
    """Billable usage of a completed task (migration 117)."""

    # Audio length the task is priced by (3 decimals); ``None`` when unreadable.
    audio_seconds: float | None
    # The result was taken from an identical earlier task (no upstream call).
    reused: bool


class AsrTaskPricingResponse(BaseModel):
    """Price of a completed task. ``amount`` is 0 (``waived``) while the bound
    rule's charge switch is off, which is the default (migration 124).

    Amounts are decimal strings in major currency units with 8 decimals.
    """

    # Price of the model's bound rule for this usage; ``None`` when not priced.
    list_amount: str | None
    # Charged amount: ``"0.00000000"`` while ``waived``.
    amount: str
    # Currency of ``list_amount``; ``None`` when not priced.
    currency: str | None
    waived: bool


class AsrTaskResponse(BaseModel):
    """One task record (``GET /v1/asr/task/{task_id}`` and list items)."""

    task_id: str
    task_type: str
    # Model chosen at submit time; ``funasr`` for tasks created before migration 115.
    model: str
    status: str
    created_at: str
    result: AsrTaskResultResponse | None
    error: str | None
    updated_at: str | None
    # Completed tasks since migration 117 only; ``None`` otherwise.
    usage: AsrTaskUsageResponse | None = None
    pricing: AsrTaskPricingResponse | None = None


class AsrTaskStatsResponse(BaseModel):
    """Per-status counters (original keys)."""

    pending: int
    processing: int
    completed: int
    failed: int


class AsrTaskListResponse(BaseModel):
    """``GET /v1/asr/task/list``."""

    total: int
    stats: AsrTaskStatsResponse
    max_workers: int
    tasks: list[AsrTaskResponse]


class AsrTaskCancelResponse(BaseModel):
    """``POST /v1/asr/task/cancel/{task_id}``."""

    task_id: str
    status: str
    message: str


class AsrModelConstraintsResponse(BaseModel):
    """Limits declared in a model's YAML; ``None`` = not declared."""

    max_file_size_mb: int | None = None
    max_duration_seconds: float | None = None
    formats: list[str] | None = None


class AsrModelFeaturesResponse(BaseModel):
    """Result features declared in a model's YAML; both keys always present."""

    # Results tell speakers apart.
    diarization: bool = False
    # Sentences carry start / end times.
    segment_timestamps: bool = False


class AsrProviderModelOptionResponse(BaseModel):
    """One YAML model declaration, for endpoint setup forms."""

    model_id: str
    provider: str
    provider_model_name: str
    capabilities: list[str] = Field(default_factory=list)
    features: AsrModelFeaturesResponse = Field(default_factory=AsrModelFeaturesResponse)
    default_params: dict[str, str | int | float | bool] = Field(default_factory=dict)
    constraints: AsrModelConstraintsResponse | None = None
    notes: str | None = None


class AsrProviderModelGroupResponse(BaseModel):
    """YAML declarations of one provider."""

    provider: str
    models: list[AsrProviderModelOptionResponse] = Field(default_factory=list)


class AsrProviderModelsResponse(BaseModel):
    """``GET /v1/asr/provider_models``: the whole YAML catalog."""

    providers: list[AsrProviderModelGroupResponse] = Field(default_factory=list)
    models: list[AsrProviderModelOptionResponse] = Field(default_factory=list)


class AsrConfiguredModelOptionResponse(BaseModel):
    """One callable model (never its address or key)."""

    model: str
    provider: str
    provider_model: str
    timeout_seconds: float
    capabilities: list[str] = Field(default_factory=list)
    features: AsrModelFeaturesResponse = Field(default_factory=AsrModelFeaturesResponse)
    constraints: AsrModelConstraintsResponse | None = None
    notes: str | None = None


class AsrProviderOptionResponse(BaseModel):
    """Callable model ids of one provider."""

    provider: str
    models: list[str] = Field(default_factory=list)


class AsrConfiguredModelsResponse(BaseModel):
    """``GET /v1/asr/models``: models a submit may name right now."""

    models: list[AsrConfiguredModelOptionResponse] = Field(default_factory=list)
    providers: list[AsrProviderOptionResponse] = Field(default_factory=list)


class AsrModelEndpointResponse(BaseModel):
    """One ``multimedia_models`` row; the key is only returned masked."""

    id: int
    uuid: str
    domain: str
    model_id: str
    provider: str
    provider_model_name: str
    endpoint_kind: str
    base_url: str | None = None
    api_key_ciphertext_masked: str
    auth_kind: str
    priority: int
    weight: int
    max_concurrency: int | None = None
    rpm_limit: int | None = None
    status: str
    circuit_state: str
    extra_config: dict[str, Any] = Field(default_factory=dict)


__all__ = [
    "AsrConfiguredModelOptionResponse",
    "AsrConfiguredModelsResponse",
    "AsrDialogueResultResponse",
    "AsrModelConstraintsResponse",
    "AsrModelEndpointResponse",
    "AsrModelFeaturesResponse",
    "AsrProviderModelGroupResponse",
    "AsrProviderModelOptionResponse",
    "AsrProviderModelsResponse",
    "AsrProviderOptionResponse",
    "AsrSentenceResponse",
    "AsrSentencesResultResponse",
    "AsrServiceStatusResponse",
    "AsrTaskCancelResponse",
    "AsrTaskListResponse",
    "AsrTaskPricingResponse",
    "AsrTaskResponse",
    "AsrTaskResultResponse",
    "AsrTaskStatsResponse",
    "AsrTaskSubmitResponse",
    "AsrTaskUsageResponse",
    "AsrTextResultResponse",
]
