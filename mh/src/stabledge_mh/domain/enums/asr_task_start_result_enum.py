"""Answer of a capacity-bounded ASR task start."""

from __future__ import annotations

from enum import Enum


class AsrTaskStartResultEnum(str, Enum):
    """What ``AsrTaskRepository.start_if_capacity`` did with one task.

    Never stored or sent to callers; the service decides with it whether to
    recognize, ask again later, or log the row's real status.
    """

    STARTED = "started"
    """The task was this worker's ``waiting`` task and is now ``processing``."""
    FULL = "full"
    """The model is at its limit in all gateway processes; the task stays ``waiting``."""
    DUPLICATE = "duplicate"
    """An identical task of the same company (same reuse key) is ``processing``
    with a live lease; the task stays ``waiting`` to take its result (16.7)."""
    GONE = "gone"
    """The task is no longer this worker's ``waiting`` task (cancelled, reclaimed, absent)."""


__all__ = ["AsrTaskStartResultEnum"]
