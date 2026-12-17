"""Lifecycle status enum for asynchronous image generation tasks.

The async submission surface (``POST /v1/image/generations`` and
``POST /v1/image/edits``) tracks one row in ``image_generation_job``
per submission. The polling / cancel surface lives under
``/v1/image/tasks/{task_id}``; the public identifier ``task_id`` is
the same value as the internal ``job_id`` on disk, surfaced by the
projection layer. The lifecycle is
modelled as a small, closed enum so the PG CHECK constraint, the
Redis hot status, the API response, and the worker state machine
all agree on the legal values.

Why an enum (not free strings):

* Workers and the submit API must publish exactly the same status
  literal -- a typo in either path would silently produce ghost
  states like ``runing`` that look healthy in logs but fail the PG
  CHECK constraint on commit. The enum forces the typo into a
  compile-time / lint-time failure.
* The DB CHECK constraint, the hot status Redis hash, and the API
  response read the values via ``Enum.value`` so the wire shape and
  the storage shape can never drift.

The terminal states are pinned by :data:`TERMINAL_STATES` so any
new state added later forces an explicit decision: workers refuse
to acknowledge a non-terminal job, status APIs cache only terminal
state, and reconciliation jobs only treat terminal rows as final.
"""

from __future__ import annotations

from enum import Enum
from typing import FrozenSet

from stabledge_mh.config.constants import (
    IMAGE_JOB_STATUS_CANCELED,
    IMAGE_JOB_STATUS_FAILED,
    IMAGE_JOB_STATUS_QUEUED,
    IMAGE_JOB_STATUS_RUNNING,
    IMAGE_JOB_STATUS_SUCCEEDED,
)


class ImageJobStatusEnum(str, Enum):
    """Closed set of states for an :class:`ImageGenerationJob` row."""

    QUEUED = IMAGE_JOB_STATUS_QUEUED
    RUNNING = IMAGE_JOB_STATUS_RUNNING
    SUCCEEDED = IMAGE_JOB_STATUS_SUCCEEDED
    FAILED = IMAGE_JOB_STATUS_FAILED
    CANCELED = IMAGE_JOB_STATUS_CANCELED


TERMINAL_STATES: FrozenSet[ImageJobStatusEnum] = frozenset(
    {
        ImageJobStatusEnum.SUCCEEDED,
        ImageJobStatusEnum.FAILED,
        ImageJobStatusEnum.CANCELED,
    }
)


def is_terminal(status: ImageJobStatusEnum) -> bool:
    """Return True iff ``status`` represents a finished job.

    Centralised so the worker (decides whether to skip a claimed
    message), the cancel handler (decides whether to mark or no-op),
    and the status API (decides whether to refresh Redis TTL or
    skip) share one definition.
    """
    return status in TERMINAL_STATES


__all__ = [
    "TERMINAL_STATES",
    "ImageJobStatusEnum",
    "is_terminal",
]
