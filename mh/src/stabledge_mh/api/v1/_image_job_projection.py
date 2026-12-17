"""Request -> command and DTO -> response projections for image tasks.

Mirrors :mod:`app.api.v1._image_response_projection` for the async
surface so:

* the route module stays a thin transport adapter,
* the in-memory worker path (driven by the same
  :class:`ImageGenerationApplicationService`) and the async polling
  path do not import each other's projection helpers, and
* changes to the wire shape (new DTO field, new request field)
  land in exactly one place.

This projector is also the single seam where the internal
``job_id`` (used by ``image_generation_job`` PG table, Redis stream
field, ``ImageJobSubmitResultDTO.job_id`` etc.) flips to the
external ``task_id`` on the wire. Domain / repo / queue layers MUST
keep using ``job_id``; only this file does the rename.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.api.schemas.request import ImageGenerationRequest
from stabledge_mh.api.schemas.response import (
    ImageGenerationResponse,
    ImageJobCancelResponse,
    ImageJobDetailResponse,
    ImageJobSubmitResponse,
)
from stabledge_mh.application.commands.image_job_submit_command import (
    ImageJobSubmitCommand,
)
from stabledge_mh.application.dto.image_job import (
    ImageJobCancelResultDTO,
    ImageJobDetailDTO,
    ImageJobSubmitResultDTO,
)
from stabledge_mh.domain.enums.image_job_kind_enum import ImageJobKindEnum
from stabledge_mh.domain.models.caller_identity import BillingIdentity


def submit_command_from_request(
    *,
    kind: ImageJobKindEnum,
    request: ImageGenerationRequest,
    billing_identity: BillingIdentity,
    trace_id: str,
    request_id: str,
    idempotency_key: str | None,
) -> ImageJobSubmitCommand:
    """Build an :class:`ImageJobSubmitCommand` from the request body."""
    return ImageJobSubmitCommand(
        kind=kind,
        trace_id=trace_id,
        request_id=request_id,
        model_id=request.model,
        request_snapshot=request.model_dump(mode="json"),
        billing_identity=billing_identity,
        idempotency_key=idempotency_key,
    )


def submit_dto_to_response(
    dto: ImageJobSubmitResultDTO,
) -> ImageJobSubmitResponse:
    return ImageJobSubmitResponse(
        task_id=dto.job_id,
        status=dto.status.value,
        deduped=dto.deduped,
        kind=dto.kind.value,
        trace_id=dto.trace_id,
        request_id=dto.request_id,
        queued_at_ms=dto.queued_at_ms,
    )


def detail_dto_to_response(dto: ImageJobDetailDTO) -> ImageJobDetailResponse:
    return ImageJobDetailResponse(
        task_id=dto.job_id,
        kind=dto.kind.value,
        status=dto.status.value,
        trace_id=dto.trace_id,
        request_id=dto.request_id,
        model_id=dto.model_id,
        provider=dto.provider,
        provider_model_name=dto.provider_model_name,
        user_uuid=dto.user_uuid,
        company_uuid=dto.company_uuid,
        caller_service=dto.caller_service,
        idempotency_key=dto.idempotency_key,
        attempt_no=dto.attempt_no,
        max_attempts=dto.max_attempts,
        record_id=dto.record_id,
        queued_at_ms=dto.queued_at_ms,
        started_at_ms=dto.started_at_ms,
        finished_at_ms=dto.finished_at_ms,
        gmt_create_ms=dto.gmt_create_ms,
        gmt_modified_ms=dto.gmt_modified_ms,
        error_code=dto.error_code,
        error_message=dto.error_message,
        http_status_code=dto.http_status_code,
        request=dict(dto.request),
        result=_result_from_snapshot(dto.result),
    )


def cancel_dto_to_response(
    dto: ImageJobCancelResultDTO,
) -> ImageJobCancelResponse:
    return ImageJobCancelResponse(
        task_id=dto.job_id,
        status=dto.status.value,
        cancel_requested=dto.cancel_requested,
    )


def _result_from_snapshot(
    snapshot: dict[str, Any] | None,
) -> ImageGenerationResponse | None:
    """Project a stored result snapshot into the wire response model.

    The snapshot was produced by ``model_dump(mode="json")`` on a
    sync :class:`ImageGenerationResponse`, so the inverse projection
    is a straight ``model_validate`` call. Invalid / partial
    snapshots are surfaced as ``None`` so a polling caller never
    crashes on a corrupt row -- the audit log still has the
    original snapshot for forensic review.
    """
    if snapshot is None:
        return None
    try:
        return ImageGenerationResponse.model_validate(snapshot)
    except Exception:  # noqa: BLE001
        return None


__all__ = [
    "cancel_dto_to_response",
    "detail_dto_to_response",
    "submit_command_from_request",
    "submit_dto_to_response",
]
