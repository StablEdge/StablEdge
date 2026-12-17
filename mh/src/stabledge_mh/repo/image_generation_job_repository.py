"""Repository contract for asynchronous image generation jobs.

The async job surface needs an authoritative store for job state.
Redis (Streams / hot status / lock / cancel / idempotency) acts as
the hot path and must NEVER be treated as the source of truth: a
Redis flush, an unexpected eviction, or a worker crash during the
provider call must still leave a row in PG that the operator (and
the recovery scan) can read.

The protocol is deliberately small. Writes correspond to the
worker / submit state machine transitions:

* ``create`` -- submit API persists the initial ``queued`` row.
* ``mark_running`` -- worker claims a job for execution.
* ``mark_succeeded`` -- worker stores the response snapshot.
* ``mark_failed`` -- worker stores an error envelope.
* ``mark_canceled`` -- cancel API marks a job that never started, or
  worker observes a cancel flag and stops at a quiescent point.
* ``record_cancel_request`` -- mark a non-terminal row as cancel-
  requested without altering the running flow; the worker reads
  this to decide its terminal state on its own schedule.

Reads cover the API and worker recovery paths:

* ``get_by_job_id`` / ``find_by_idempotency`` -- API.
* ``find_stale_running`` -- worker boot-time reconciliation.
"""

from __future__ import annotations

from typing import Protocol, Sequence

from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob


class ImageGenerationJobRepository(Protocol):
    """Protocol for persisting and reading async image job rows."""

    async def create(self, job: ImageGenerationJob) -> ImageGenerationJob:
        """Insert one job row and return the stored instance.

        Raises ``ValueError`` on duplicate ``job_id`` so callers can
        treat the violation as a programmer error (UUID collision).
        """
        ...

    async def get_by_job_id(self, job_id: str) -> ImageGenerationJob | None:
        """Look up one job by hub-side ``job_id``; return ``None`` on miss."""
        ...

    async def find_by_idempotency(
        self,
        *,
        caller_service: str,
        idempotency_key: str,
    ) -> ImageGenerationJob | None:
        """Return the latest job that matches ``(caller_service, key)``.

        Used by the submit API to short-circuit retries without
        creating duplicate rows. Returns ``None`` when no row exists
        or the idempotency key is empty.
        """
        ...

    async def mark_running(
        self,
        *,
        job_id: str,
        attempt_no: int,
        started_at_ms: int,
        now_ms: int,
        provider: str | None = None,
        provider_model_name: str | None = None,
        expected_statuses: Sequence[ImageJobStatusEnum] = (ImageJobStatusEnum.QUEUED,),
    ) -> ImageGenerationJob:
        """Transition the row to ``running`` and stamp metadata.

        ``expected_statuses`` guards against a worker overwriting a
        terminal status (most commonly ``canceled``) when a cancel
        request raced with the consume call. Implementations MUST
        raise :class:`ImageJobStateConflictException` if the current
        status is not one of ``expected_statuses``; the worker uses
        that signal to ack the queue message without invoking the
        provider.
        """
        ...

    async def mark_succeeded(
        self,
        *,
        job_id: str,
        result_snapshot: dict,
        finished_at_ms: int,
        now_ms: int,
        record_id: str | None = None,
        provider: str | None = None,
        provider_model_name: str | None = None,
    ) -> ImageGenerationJob:
        """Stamp a successful terminal state on the row."""
        ...

    async def mark_failed(
        self,
        *,
        job_id: str,
        error_code: str,
        error_message: str,
        http_status_code: int | None,
        finished_at_ms: int,
        now_ms: int,
        provider: str | None = None,
        provider_model_name: str | None = None,
    ) -> ImageGenerationJob:
        """Stamp a failed terminal state on the row."""
        ...

    async def mark_canceled(
        self,
        *,
        job_id: str,
        finished_at_ms: int,
        now_ms: int,
    ) -> ImageGenerationJob:
        """Stamp a canceled terminal state on the row."""
        ...

    async def find_stale_running(
        self,
        *,
        older_than_ms: int,
    ) -> list[ImageGenerationJob]:
        """Return ``running`` rows that have been idle longer than ``older_than_ms``.

        Workers run this at boot to detect jobs orphaned by a crash;
        the caller decides whether to re-queue, fail, or alert.
        """
        ...

    async def update_status(
        self,
        *,
        job_id: str,
        status: ImageJobStatusEnum,
        now_ms: int,
    ) -> ImageGenerationJob:
        """Transition an arbitrary status. Used by the recovery path
        to mark stale ``running`` rows as ``failed`` and by tests.

        Callers MUST validate the transition externally; the
        repository does not enforce a state machine because the
        application service and the worker share the responsibility.
        """
        ...


__all__ = ["ImageGenerationJobRepository"]
