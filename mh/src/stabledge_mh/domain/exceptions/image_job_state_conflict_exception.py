"""Conflict raised when a state-guarded image job mutation is rejected.

Used by :class:`ImageGenerationJobRepository` implementations and
their callers (notably the async image-job worker) to signal that
a conditional update failed because the row's current status no
longer matches the expected status.

Concrete scenario this guards against:

* Worker pulls a queued message from the Redis stream and prepares
  to mark the row ``running``.
* In the gap between the consume call and the ``mark_running`` SQL,
  a cancel request flips the row to ``canceled`` via the cancel API.
* Without a state guard the worker would happily overwrite
  ``canceled`` with ``running``, leak past the cancel intent, and
  resurrect the provider call.
* With this exception, the worker observes the conflict, treats
  the canceled row as terminal, and acknowledges the queue message
  without invoking the provider.

The exception intentionally does NOT inherit from
:class:`AppBaseException` because it is an internal control-flow
signal between the repository and the worker, not a user-facing
error. If a caller wants to surface a 409 to a client they should
catch this and translate to a domain-specific
:class:`AppBaseException` subclass.
"""

from __future__ import annotations

from typing import Sequence


class ImageJobStateConflictException(Exception):
    """Conditional state transition rejected by an image-job repository.

    Attributes:
        job_id: identifier of the row whose update was rejected.
        expected_statuses: statuses the caller was willing to accept
            as the pre-image of the transition. Captured as raw strings
            so the exception stays decoupled from ``ImageJobStatusEnum``
            and is safe to log / serialise.
        actual_status: status the row currently has, or ``None`` if
            the row is missing entirely (which normally would be a
            different error -- the caller chose to reuse this
            exception only when the repository can't tell the two
            cases apart).
    """

    def __init__(
        self,
        *,
        job_id: str,
        expected_statuses: Sequence[str],
        actual_status: str | None,
    ) -> None:
        self.job_id = job_id
        self.expected_statuses = tuple(expected_statuses)
        self.actual_status = actual_status
        super().__init__(
            "image_generation_job state transition rejected: "
            f"job_id='{job_id}' expected={list(self.expected_statuses)} "
            f"actual={actual_status!r}"
        )


__all__ = ["ImageJobStateConflictException"]
