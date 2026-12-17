"""Lifecycle status enum for asynchronous video generation tasks."""

from __future__ import annotations

from enum import Enum
from typing import FrozenSet

from stabledge_mh.domain.exceptions.video_task_state_conflict_exception import (
    VideoTaskStateConflictException,
)


class VideoTaskStatusEnum(str, Enum):
    """Closed set of states for a video generation task row."""

    QUEUED = "queued"
    SUBMITTING = "submitting"
    SUBMITTED = "submitted"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    CANCELED = "canceled"
    EXPIRED = "expired"

    def is_terminal(self) -> bool:
        """Return True iff this status represents a final task state."""
        return self in TERMINAL_STATES

    def can_transition_to(self, target: "VideoTaskStatusEnum") -> bool:
        """Return True when ``target`` is a valid next lifecycle state."""
        if self == target:
            return not self.is_terminal()
        return target in ALLOWED_TRANSITIONS.get(self, frozenset())

    def assert_can_transition_to(
        self,
        target: "VideoTaskStatusEnum",
        *,
        task_id: str,
    ) -> None:
        """Raise when the lifecycle would overwrite an invalid state."""
        if self.can_transition_to(target):
            return
        raise VideoTaskStateConflictException(
            task_id=task_id,
            current_status=self.value,
            target_status=target.value,
        )


TERMINAL_STATES: FrozenSet[VideoTaskStatusEnum] = frozenset(
    {
        VideoTaskStatusEnum.SUCCEEDED,
        VideoTaskStatusEnum.FAILED,
        VideoTaskStatusEnum.CANCELED,
        VideoTaskStatusEnum.EXPIRED,
    }
)

ALLOWED_TRANSITIONS: dict[VideoTaskStatusEnum, FrozenSet[VideoTaskStatusEnum]] = {
    VideoTaskStatusEnum.QUEUED: frozenset(
        {
            VideoTaskStatusEnum.SUBMITTING,
            VideoTaskStatusEnum.SUBMITTED,
            VideoTaskStatusEnum.CANCELED,
        }
    ),
    VideoTaskStatusEnum.SUBMITTING: frozenset(
        {
            VideoTaskStatusEnum.SUBMITTED,
            VideoTaskStatusEnum.FAILED,
            VideoTaskStatusEnum.CANCELED,
        }
    ),
    VideoTaskStatusEnum.SUBMITTED: frozenset(
        {
            VideoTaskStatusEnum.RUNNING,
            VideoTaskStatusEnum.SUCCEEDED,
            VideoTaskStatusEnum.FAILED,
            VideoTaskStatusEnum.CANCELED,
            VideoTaskStatusEnum.EXPIRED,
        }
    ),
    VideoTaskStatusEnum.RUNNING: frozenset(
        {
            VideoTaskStatusEnum.SUCCEEDED,
            VideoTaskStatusEnum.FAILED,
            VideoTaskStatusEnum.CANCELED,
            VideoTaskStatusEnum.EXPIRED,
        }
    ),
    VideoTaskStatusEnum.SUCCEEDED: frozenset(),
    VideoTaskStatusEnum.FAILED: frozenset(),
    VideoTaskStatusEnum.CANCELED: frozenset(),
    VideoTaskStatusEnum.EXPIRED: frozenset(),
}


def is_terminal(status: VideoTaskStatusEnum) -> bool:
    """Return True iff ``status`` represents a finished task."""
    return status in TERMINAL_STATES


__all__ = [
    "ALLOWED_TRANSITIONS",
    "TERMINAL_STATES",
    "VideoTaskStatusEnum",
    "is_terminal",
]
