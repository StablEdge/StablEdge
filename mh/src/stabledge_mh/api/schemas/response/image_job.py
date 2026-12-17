"""Async image-task response schemas.

Three schemas mirror the three API endpoints:

* :class:`ImageJobSubmitResponse` for ``POST /v1/image/generations`` and
  ``POST /v1/image/edits`` (async submit, returns ``202 Accepted``).
* :class:`ImageJobDetailResponse` for ``GET /v1/image/tasks/{task_id}``.
* :class:`ImageJobCancelResponse` for
  ``POST /v1/image/tasks/{task_id}/cancel``.

The wire identifier is named ``task_id`` because the resource is named
``task`` externally. Internally the implementation (DTO ``job_id``,
``image_generation_job`` table, Redis stream fields, ``ImageJob*``
domain types) keeps the ``job`` naming to avoid renaming stable
PG / Redis schemas; the projection layer
(:mod:`app.api.v1._image_job_projection`) is the single seam where
the rename happens.

The detail response embeds the
:class:`ImageGenerationResponse` shape inside ``result`` so callers
polling for a finished task see the same fields they would have
received from the (now-removed) synchronous ``POST /v1/image/generations``.
The field is ``None`` until the task succeeds.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from stabledge_mh.api.schemas.response.image import ImageGenerationResponse


class ImageJobSubmitResponse(BaseModel):
    """Envelope returned by ``POST /v1/image/(generations|edits)``."""

    task_id: str = Field(
        description=(
            "Hub-side identifier for the new (or deduplicated) task. "
            "Use it with ``GET /v1/image/tasks/{task_id}``."
        ),
    )
    status: str = Field(
        description=(
            "Lifecycle status of the task at submit time. "
            "Fresh submissions return ``queued``; idempotent retries "
            "may return any state including terminal ones."
        ),
    )
    deduped: bool = Field(
        description=(
            "``True`` iff the submission collapsed onto an existing "
            "idempotent task; ``False`` for a fresh insert."
        ),
    )
    kind: str = Field(description="One of ``image_generation`` / ``image_edit``.")
    trace_id: str
    request_id: str
    queued_at_ms: int = Field(
        description="Unix-ms timestamp the row was enqueued.",
    )


class ImageJobDetailResponse(BaseModel):
    """Envelope returned by ``GET /v1/image/tasks/{task_id}``."""

    task_id: str
    kind: str
    status: str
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
    request: dict[str, Any] = Field(
        default_factory=dict,
        description=(
            "Verbatim submit-time request body. Workers reconstruct the "
            "command from this snapshot so it stays available for "
            "forensic replay."
        ),
    )
    result: ImageGenerationResponse | None = Field(
        default=None,
        description=(
            "Successful-result envelope mirroring the "
            "``ImageGenerationResponse``. ``None`` until the task "
            "reaches ``succeeded``."
        ),
    )


class ImageJobCancelResponse(BaseModel):
    """Envelope returned by ``POST /v1/image/tasks/{task_id}/cancel``."""

    task_id: str
    status: str = Field(
        description=(
            "Lifecycle status after the cancel call. Already-terminal "
            "tasks surface their existing status unchanged."
        ),
    )
    cancel_requested: bool = Field(
        description=(
            "``True`` when the cancel call set a flag or transitioned a "
            "``queued`` row directly to ``canceled``; ``False`` when "
            "the task had already reached a terminal state."
        ),
    )


__all__ = [
    "ImageJobCancelResponse",
    "ImageJobDetailResponse",
    "ImageJobSubmitResponse",
]
