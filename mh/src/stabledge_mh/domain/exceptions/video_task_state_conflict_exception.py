"""Internal conflict raised when a video task state transition is rejected."""

from __future__ import annotations


class VideoTaskStateConflictException(Exception):
    """A video task state transition attempted to overwrite an invalid state."""

    def __init__(
        self,
        *,
        task_id: str,
        current_status: str,
        target_status: str,
    ) -> None:
        self.task_id = task_id
        self.current_status = current_status
        self.target_status = target_status
        super().__init__(
            "video_generation_task state transition rejected: "
            f"task_id='{task_id}' current='{current_status}' target='{target_status}'"
        )


__all__ = ["VideoTaskStateConflictException"]
