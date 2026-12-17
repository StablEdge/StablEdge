"""Recognition task kinds supported by the ASR domain."""

from __future__ import annotations

from enum import Enum


class AsrTaskTypeEnum(str, Enum):
    """Task type values stored on each task (original ``task_type`` strings)."""

    TEXT = "text"
    TEXT_SPK = "text-spk"
    TEXT_SPK_TIME = "text-spk-time"


__all__ = ["AsrTaskTypeEnum"]
