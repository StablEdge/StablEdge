"""Domain model for a persisted asynchronous video generation task."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum


@dataclass(slots=True)
class VideoGenerationTask:
    """One local video generation task row."""

    task_id: str
    trace_id: str
    request_id: str
    status: VideoTaskStatusEnum
    model_id: str
    provider: str
    provider_model_name: str
    request_snapshot: dict[str, Any]
    user_uuid: str
    company_uuid: str
    caller_service: str
    queued_at_ms: int
    gmt_create_ms: int
    gmt_modified_ms: int
    provider_task_id: str | None = None
    provider_request_snapshot: dict[str, Any] | None = None
    result_snapshot: dict[str, Any] | None = None
    provider_response_snapshot: dict[str, Any] | None = None
    raw_usage: dict[str, Any] | None = None
    error_code: str | None = None
    error_message: str | None = None
    http_status_code: int | None = None
    idempotency_key: str | None = None
    submitted_at_ms: int | None = None
    started_at_ms: int | None = None
    finished_at_ms: int | None = None
    attempt_count: int = 0
    max_attempts: int = 1
    next_poll_at_ms: int | None = None
    last_poll_at_ms: int | None = None
    extra: dict[str, Any] = field(default_factory=dict)


__all__ = ["VideoGenerationTask"]
