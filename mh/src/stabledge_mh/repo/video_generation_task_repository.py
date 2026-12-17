"""Repository contract for asynchronous video generation tasks."""

from __future__ import annotations

from typing import Protocol, Sequence

from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask


class VideoGenerationTaskRepository(Protocol):
    """Protocol for persisting and reading video task rows."""

    async def create(self, task: VideoGenerationTask) -> VideoGenerationTask:
        """Insert one local video task row."""
        ...

    async def get_by_task_id(self, task_id: str) -> VideoGenerationTask | None:
        """Return one task by hub-side task id."""
        ...

    async def get_by_provider_task_id(
        self,
        provider_task_id: str,
    ) -> VideoGenerationTask | None:
        """Return one task by provider-side task id."""
        ...

    async def find_by_idempotency(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
    ) -> VideoGenerationTask | None:
        """Return one task matching ``(caller_service, idempotency_key)``."""
        ...

    async def list_refreshable(
        self,
        *,
        limit: int,
    ) -> list[VideoGenerationTask]:
        """Return non-terminal tasks that have a provider task id."""
        ...

    async def mark_submitted(
        self,
        *,
        task_id: str,
        provider_task_id: str,
        submitted_at_ms: int,
        now_ms: int,
        provider_request_snapshot: dict | None = None,
    ) -> VideoGenerationTask:
        """Store the upstream task id after a successful submit."""
        ...

    async def mark_submitting(
        self,
        *,
        task_id: str,
        started_at_ms: int,
        now_ms: int,
        attempt_count: int | None = None,
        expected_statuses: Sequence[VideoTaskStatusEnum] = (
            VideoTaskStatusEnum.QUEUED,
        ),
    ) -> VideoGenerationTask:
        """Mark a local task as being submitted to the upstream provider."""
        ...

    async def mark_running(
        self,
        *,
        task_id: str,
        started_at_ms: int,
        now_ms: int,
        attempt_count: int | None = None,
        last_poll_at_ms: int | None = None,
        next_poll_at_ms: int | None = None,
        expected_statuses: Sequence[VideoTaskStatusEnum] = (
            VideoTaskStatusEnum.SUBMITTED,
        ),
    ) -> VideoGenerationTask:
        """Transition a submitted task to running."""
        ...

    async def mark_succeeded(
        self,
        *,
        task_id: str,
        result_snapshot: dict,
        provider_response_snapshot: dict | None,
        raw_usage: dict | None,
        finished_at_ms: int,
        now_ms: int,
    ) -> VideoGenerationTask:
        """Stamp a successful terminal result."""
        ...

    async def mark_failed(
        self,
        *,
        task_id: str,
        error_code: str,
        error_message: str,
        http_status_code: int | None,
        provider_response_snapshot: dict | None,
        finished_at_ms: int,
        now_ms: int,
    ) -> VideoGenerationTask:
        """Stamp a failed terminal result."""
        ...

    async def mark_expired(
        self,
        *,
        task_id: str,
        error_code: str,
        error_message: str,
        provider_response_snapshot: dict | None,
        finished_at_ms: int,
        now_ms: int,
    ) -> VideoGenerationTask:
        """Stamp an expired terminal result."""
        ...

    async def mark_canceled(
        self,
        *,
        task_id: str,
        finished_at_ms: int,
        now_ms: int,
    ) -> VideoGenerationTask:
        """Stamp a canceled terminal result."""
        ...

    async def mark_result(
        self,
        *,
        task_id: str,
        status: VideoTaskStatusEnum,
        result_snapshot: dict | None,
        provider_response_snapshot: dict | None,
        raw_usage: dict | None,
        error_code: str | None,
        error_message: str | None,
        http_status_code: int | None,
        finished_at_ms: int | None,
        now_ms: int,
    ) -> VideoGenerationTask:
        """Apply a provider poll result to the local row."""
        ...


__all__ = ["VideoGenerationTaskRepository"]
