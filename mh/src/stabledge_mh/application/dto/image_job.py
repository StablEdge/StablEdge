"""Application-layer DTOs for the asynchronous image task surface.

Mirrors the role of
:mod:`app.application.dto.image_catalog` for the read paths: the
DTOs decouple the API schema from the domain model so future
internal changes to :class:`ImageGenerationJob` do not require
breaking the public response shape.

Three DTOs cover the API endpoints:

* :class:`ImageJobSubmitResultDTO` -- response envelope of
  ``POST /v1/image/generations`` and ``POST /v1/image/edits``
  (async submission; returns ``202 + task_id``).
* :class:`ImageJobDetailDTO` -- response envelope of
  ``GET /v1/image/tasks/{task_id}``.
* :class:`ImageJobCancelResultDTO` -- response envelope of
  ``POST /v1/image/tasks/{task_id}/cancel``.

Externally the public identifier is ``task_id`` and the URL space
lives under ``/v1/image/tasks/``. The class names (and ``job_id``
attribute) keep the internal ``job`` naming because the domain
model, ``image_generation_job`` table and Redis stream fields are
all still job-centric; the projection layer
(``app.api.v1._image_job_projection``) is the single seam where
internal ``job_id`` flips to external ``task_id``.

Whether the submission was deduplicated against an existing
idempotent job is captured by :attr:`ImageJobSubmitResultDTO.deduped`
so callers do not need to compare ``created_at`` snapshots to tell
"new" from "retry".
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.enums.image_job_kind_enum import ImageJobKindEnum
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum


@dataclass(slots=True, frozen=True)
class ImageJobSubmitResultDTO:
    """Outcome of an async submission (``POST /v1/image/generations`` or
    ``POST /v1/image/edits``).

    :ivar job_id: hub-side identifier the caller polls with. The
        public response renames this to ``task_id`` at the projection
        layer; this attribute keeps the internal name.
    :ivar status: state of the job at submit time. New submissions
        return :attr:`ImageJobStatusEnum.QUEUED`; an idempotent
        retry against a finished job may return any terminal state.
    :ivar deduped: ``True`` when the submission collapsed onto an
        existing idempotent job; ``False`` for a fresh insert.
    :ivar kind: submission kind echoed back for caller convenience.
    :ivar trace_id: distributed trace id assigned at submit time.
    :ivar request_id: per-submission id assigned at submit time.
    :ivar queued_at_ms: unix-ms timestamp the row was enqueued.
    """

    job_id: str
    status: ImageJobStatusEnum
    deduped: bool
    kind: ImageJobKindEnum
    trace_id: str
    request_id: str
    queued_at_ms: int


@dataclass(slots=True, frozen=True)
class ImageJobDetailDTO:
    """Full snapshot of an async image task, surfaced to
    ``GET /v1/image/tasks/{task_id}``."""

    job_id: str
    kind: ImageJobKindEnum
    status: ImageJobStatusEnum
    trace_id: str
    request_id: str
    model_id: str
    provider: str | None
    provider_model_name: str | None
    user_uuid: str
    company_uuid: str
    caller_service: str
    idempotency_key: str | None
    attempt_no: int
    max_attempts: int
    record_id: str | None
    queued_at_ms: int
    started_at_ms: int | None
    finished_at_ms: int | None
    gmt_create_ms: int
    gmt_modified_ms: int
    error_code: str | None
    error_message: str | None
    http_status_code: int | None
    result: dict[str, Any] | None
    request: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True, frozen=True)
class ImageJobCancelResultDTO:
    """Outcome of a ``POST /v1/image/tasks/{task_id}/cancel`` call.

    :ivar job_id: id echoed back so the response carries the
        polled identifier. The public response renames this to
        ``task_id`` at the projection layer; the attribute name
        stays job-centric internally.
    :ivar status: status of the job after the cancel call. Already-
        terminal jobs surface their existing status untouched.
    :ivar cancel_requested: ``True`` when this call set the cancel
        flag (or transitioned the row from ``queued`` to ``canceled``
        directly); ``False`` when the job was already terminal so
        the cancel is a no-op.
    """

    job_id: str
    status: ImageJobStatusEnum
    cancel_requested: bool


__all__ = [
    "ImageJobCancelResultDTO",
    "ImageJobDetailDTO",
    "ImageJobSubmitResultDTO",
]
