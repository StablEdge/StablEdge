"""Asynchronous image-task HTTP API.

Four endpoints back the long-running image generation / edit
workflow. The external resource is named ``task`` and the public
identifier on the wire is ``task_id``; internally the implementation
(``image_generation_job`` table, Redis stream fields, ``ImageJob*``
DTOs / domain types) keeps the historical ``job`` naming to avoid an
invasive rename of stable PG / Redis schemas. The projection layer is
the single seam where ``job_id`` flips to ``task_id``.

* ``POST /v1/image/generations`` -- submit a generation task; returns
  ``202`` plus the task id.
* ``POST /v1/image/edits`` -- submit an edit task; ``image_urls`` is
  mandatory.
* ``GET /v1/image/tasks/{task_id}`` -- read task state, including the
  successful response snapshot once ``status=succeeded``.
* ``POST /v1/image/tasks/{task_id}/cancel`` -- best-effort cancel.

The routes intentionally stay thin: request parsing, billing
identity propagation, response projection. All business orchestration
(validation, idempotency, queueing, hot status, cancel) lives in
:class:`ImageJobApplicationService`. New backends (different queue,
new persistence implementation) are wired through the composition
root without touching this file.
"""

from __future__ import annotations

from fastapi import APIRouter, Body, Depends, Header, Request, status

from stabledge_mh.api.dependencies import (
    BillingIdentity,
    get_billing_identity,
)
from stabledge_mh.api.dependencies.image_job_runtime import (
    get_image_job_application_service,
)
from stabledge_mh.api.schemas.request import (
    ImageJobEditsRequest,
    ImageJobGenerationsRequest,
)
from stabledge_mh.api.schemas.response import (
    ImageJobCancelResponse,
    ImageJobDetailResponse,
    ImageJobSubmitResponse,
)
from stabledge_mh.api.v1._image_job_projection import (
    cancel_dto_to_response,
    detail_dto_to_response,
    submit_command_from_request,
    submit_dto_to_response,
)
from stabledge_mh.application.services.image_job_application_service import (
    ImageJobApplicationService,
)
from stabledge_mh.config.constants import (
    IMAGE_EDITS_ROUTE,
    IMAGE_GENERATIONS_ROUTE,
    IMAGE_JOB_IDEMPOTENCY_HEADER,
    IMAGE_JOB_IDEMPOTENCY_KEY_MAX_LENGTH,
    IMAGE_TASK_CANCEL_ROUTE,
    IMAGE_TASK_DETAIL_ROUTE,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.image_job_kind_enum import ImageJobKindEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.infra.logging.trace import new_request_id, new_trace_id

router = APIRouter(tags=["image-tasks"])


def _parse_idempotency_header(raw: str | None) -> str | None:
    """Validate the optional ``Idempotency-Key`` header.

    The header is accepted as ``None`` (not supplied) or a stripped
    string up to :data:`IMAGE_JOB_IDEMPOTENCY_KEY_MAX_LENGTH` bytes.
    Blank-after-strip raises ``VALIDATION_ERROR`` so callers do not
    silently get a non-idempotent submission when they meant to
    pass a key.
    """
    if raw is None:
        return None
    if not isinstance(raw, str):
        raise ValidationException(
            message=(f"header {IMAGE_JOB_IDEMPOTENCY_HEADER} must be a string"),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    stripped = raw.strip()
    if not stripped:
        raise ValidationException(
            message=(f"header {IMAGE_JOB_IDEMPOTENCY_HEADER} must be non-empty when supplied"),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if len(stripped) > IMAGE_JOB_IDEMPOTENCY_KEY_MAX_LENGTH:
        raise ValidationException(
            message=(
                f"header {IMAGE_JOB_IDEMPOTENCY_HEADER} exceeds maximum length "
                f"of {IMAGE_JOB_IDEMPOTENCY_KEY_MAX_LENGTH} characters"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return stripped


def _resolve_trace_ids(http_request: Request) -> tuple[str, str]:
    """Read trace / request ids from middleware state; fall back to new ids."""
    trace_id = getattr(http_request.state, "trace_id", None) or new_trace_id()
    request_id = getattr(http_request.state, "request_id", None) or new_request_id()
    return trace_id, request_id


@router.post(
    IMAGE_GENERATIONS_ROUTE,
    response_model=ImageJobSubmitResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def submit_image_generation_task(
    http_request: Request,
    request: ImageJobGenerationsRequest,
    billing_identity: BillingIdentity = Depends(get_billing_identity),
    idempotency_key: str | None = Header(default=None, alias=IMAGE_JOB_IDEMPOTENCY_HEADER),
    service: ImageJobApplicationService = Depends(get_image_job_application_service),
) -> ImageJobSubmitResponse:
    """Queue a long-running image generation task.

    Returns ``202 Accepted`` together with the hub-side ``task_id``;
    callers poll ``GET /v1/image/tasks/{task_id}`` for the result.
    Re-submitting with the same ``Idempotency-Key`` returns the
    existing task rather than creating a duplicate.
    """
    trace_id, request_id = _resolve_trace_ids(http_request)
    key = _parse_idempotency_header(idempotency_key)
    command = submit_command_from_request(
        kind=ImageJobKindEnum.IMAGE_GENERATION,
        request=request,
        billing_identity=billing_identity,
        trace_id=trace_id,
        request_id=request_id,
        idempotency_key=key,
    )
    result = await service.submit(command)
    return submit_dto_to_response(result)


@router.post(
    IMAGE_EDITS_ROUTE,
    response_model=ImageJobSubmitResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def submit_image_edit_task(
    http_request: Request,
    request: ImageJobEditsRequest,
    billing_identity: BillingIdentity = Depends(get_billing_identity),
    idempotency_key: str | None = Header(default=None, alias=IMAGE_JOB_IDEMPOTENCY_HEADER),
    service: ImageJobApplicationService = Depends(get_image_job_application_service),
) -> ImageJobSubmitResponse:
    """Queue a long-running image edit task.

    Same shape as the generation submission with the additional
    requirement that ``image_urls`` carries at least one reference
    image.
    """
    if not request.image_urls:
        raise ValidationException(
            "image edit requires at least one reference image in image_urls",
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    trace_id, request_id = _resolve_trace_ids(http_request)
    key = _parse_idempotency_header(idempotency_key)
    command = submit_command_from_request(
        kind=ImageJobKindEnum.IMAGE_EDIT,
        request=request,
        billing_identity=billing_identity,
        trace_id=trace_id,
        request_id=request_id,
        idempotency_key=key,
    )
    result = await service.submit(command)
    return submit_dto_to_response(result)


@router.get(IMAGE_TASK_DETAIL_ROUTE, response_model=ImageJobDetailResponse)
async def get_image_task_detail(
    task_id: str,
    billing_identity: BillingIdentity = Depends(get_billing_identity),
    service: ImageJobApplicationService = Depends(get_image_job_application_service),
) -> ImageJobDetailResponse:
    """Return the current state of an async image task.

    The three P1.5 caller-identity headers are mandatory: callers
    may only observe tasks they themselves submitted. Mismatches
    surface as ``IMAGE_JOB_NOT_FOUND`` so the route does not leak
    the existence of other tenants' task ids. The internal
    application service still consumes ``job_id`` because the
    PG / Redis layer keeps the historical naming; the
    ``task_id -> job_id`` substitution is a label-only flip.
    """
    dto = await service.get_detail(job_id=task_id, billing_identity=billing_identity)
    return detail_dto_to_response(dto)


@router.post(IMAGE_TASK_CANCEL_ROUTE, response_model=ImageJobCancelResponse)
async def cancel_image_task(
    task_id: str,
    _body: dict | None = Body(default=None),
    billing_identity: BillingIdentity = Depends(get_billing_identity),
    service: ImageJobApplicationService = Depends(get_image_job_application_service),
) -> ImageJobCancelResponse:
    """Request cancellation of a non-terminal image task.

    ``queued`` rows are flipped to ``canceled`` synchronously; for
    ``running`` rows the worker observes the cancel flag at its
    next safe checkpoint and converges to a terminal state on its
    own schedule. The optional body lets callers attach a reason
    in the future without breaking the route contract; today it is
    ignored.

    The three P1.5 caller-identity headers are mandatory and must
    match the row's submitter; mismatches return
    ``IMAGE_JOB_NOT_FOUND`` to avoid leaking task-id existence.
    """
    del _body
    dto = await service.request_cancel(job_id=task_id, billing_identity=billing_identity)
    return cancel_dto_to_response(dto)


__all__ = ["router"]
