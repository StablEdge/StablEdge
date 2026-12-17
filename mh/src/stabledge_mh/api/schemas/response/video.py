"""Video generation response schemas."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class VideoTaskSubmitResponse(BaseModel):
    """Envelope returned by ``POST /v1/video/generations``."""

    task_id: str
    status: str
    trace_id: str
    request_id: str
    model_id: str
    provider: str
    provider_model_name: str
    provider_task_id: str | None
    queued_at_ms: int
    submitted_at_ms: int | None


class VideoTaskDetailResponse(BaseModel):
    """Envelope returned by ``GET /v1/video/tasks/{task_id}``."""

    task_id: str
    status: str
    trace_id: str
    request_id: str
    model_id: str
    provider: str
    provider_model_name: str
    provider_task_id: str | None
    request: dict[str, Any] = Field(default_factory=dict)
    result: dict[str, Any] | None = None
    usage: dict[str, Any] | None = None
    error_code: str | None = None
    error_message: str | None = None
    http_status_code: int | None = None
    queued_at_ms: int
    submitted_at_ms: int | None
    started_at_ms: int | None
    finished_at_ms: int | None
    gmt_create_ms: int
    gmt_modified_ms: int


class VideoTaskCancelResponse(BaseModel):
    """Envelope returned by ``POST /v1/video/tasks/{task_id}/cancel``."""

    task_id: str
    status: str
    cancel_requested: bool


class VideoStatusResponse(BaseModel):
    """Video-domain health probe response."""

    status: str
    message: str
    model_count: int = Field(ge=0)


class ConfiguredVideoModelOptionResponse(BaseModel):
    """One configured video model available for task submission."""

    model: str
    provider: str
    provider_model: str
    uuid: str | None = None
    timeout_seconds: int
    capabilities: list[str] = Field(default_factory=list)
    default_params: dict[str, Any] = Field(default_factory=dict)
    constraints: dict[str, Any] | None = None
    notes: str | None = None


class VideoProviderOptionResponse(BaseModel):
    """Provider aggregate for configured video models."""

    provider: str
    models: list[str] = Field(default_factory=list)


class ConfiguredVideoModelsResponse(BaseModel):
    """Configured SQL video models available for real calls."""

    models: list[ConfiguredVideoModelOptionResponse] = Field(default_factory=list)
    providers: list[VideoProviderOptionResponse] = Field(default_factory=list)


class VideoProviderModelOptionResponse(BaseModel):
    """One YAML/registry-backed video model option for endpoint setup."""

    model_id: str
    provider: str
    provider_model_name: str
    capabilities: list[str] = Field(default_factory=list)
    endpoint_kinds: list[str] = Field(default_factory=list)
    timeout_seconds: int
    uuid: str | None = None
    default_params: dict[str, Any] = Field(default_factory=dict)
    constraints: dict[str, Any] | None = None
    notes: str | None = None


class VideoProviderModelGroupResponse(BaseModel):
    """Provider grouping used by configuration UI model/key setup forms."""

    provider: str
    models: list[VideoProviderModelOptionResponse] = Field(default_factory=list)


class VideoProviderModelsResponse(BaseModel):
    """Discovery response for configurable video provider/model catalog."""

    providers: list[VideoProviderModelGroupResponse] = Field(default_factory=list)
    models: list[VideoProviderModelOptionResponse] = Field(default_factory=list)


class VideoModelEndpointResponse(BaseModel):
    """Non-secret response for one configured video endpoint/key row."""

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


class VideoCapabilitySummaryItemResponse(BaseModel):
    """Lightweight video capability list item."""

    model_id: str
    provider: str
    provider_model: str
    capabilities: list[str] = Field(default_factory=list)


class VideoCapabilityDetailResponse(BaseModel):
    """Single-model video capability detail."""

    model_id: str
    provider: str
    provider_model: str
    domain: str = "video"
    capabilities: list[str] = Field(default_factory=list)
    default_params: dict[str, Any] = Field(default_factory=dict)
    constraints: dict[str, Any] | None = None
    notes: str | None = None


class VideoCapabilityListResponse(BaseModel):
    """Envelope for the lightweight video capability list."""

    models: list[VideoCapabilitySummaryItemResponse] = Field(default_factory=list)


class VideoCapabilityDetailListResponse(BaseModel):
    """Envelope for the full-detail video capability batch."""

    models: list[VideoCapabilityDetailResponse] = Field(default_factory=list)


__all__ = [
    "ConfiguredVideoModelOptionResponse",
    "ConfiguredVideoModelsResponse",
    "VideoCapabilityDetailListResponse",
    "VideoCapabilityDetailResponse",
    "VideoCapabilityListResponse",
    "VideoCapabilitySummaryItemResponse",
    "VideoModelEndpointResponse",
    "VideoProviderModelGroupResponse",
    "VideoProviderModelOptionResponse",
    "VideoProviderModelsResponse",
    "VideoProviderOptionResponse",
    "VideoStatusResponse",
    "VideoTaskCancelResponse",
    "VideoTaskDetailResponse",
    "VideoTaskSubmitResponse",
]
