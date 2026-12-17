"""Lifecycle status enum for asynchronous ASR tasks."""

from __future__ import annotations

from enum import Enum


class AsrTaskStatusEnum(str, Enum):
    """Task states, wire values identical to the original FunASR service.

    ``PENDING`` intentionally serialises as ``waiting`` (original
    ``TaskStatus.PENDING``); the ``stats.pending`` counter keeps the
    other name, a known mismatch.
    """

    PENDING = "waiting"
    PROCESSING = "processing"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"

    def is_terminal(self) -> bool:
        """Return True iff a worker will never change this status again."""
        return self in TERMINAL_STATES


# Finished states: they never change again and only these age out of the
# 30-minute visibility window.
TERMINAL_STATES: frozenset[AsrTaskStatusEnum] = frozenset(
    {
        AsrTaskStatusEnum.COMPLETED,
        AsrTaskStatusEnum.FAILED,
        AsrTaskStatusEnum.CANCELLED,
    }
)


__all__ = ["AsrTaskStatusEnum", "TERMINAL_STATES"]
