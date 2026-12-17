"""Application-layer DTOs for the asynchronous video task surface."""

from __future__ import annotations

from dataclasses import dataclass

from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum


@dataclass(slots=True, frozen=True)
class VideoTaskCancelResultDTO:
    """Outcome of a ``POST /v1/video/tasks/{task_id}/cancel`` call."""

    task_id: str
    status: VideoTaskStatusEnum
    cancel_requested: bool


__all__ = ["VideoTaskCancelResultDTO"]
