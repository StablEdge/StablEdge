"""Pure helpers extracted from :mod:`image_job_application_service`.

This module is intentionally side-effect-free so the main
application service stays under the ``max:500`` engineering
governance gate enforced by
``scripts/maintenance/check_file_size.py`` while keeping the
projection / authorisation / id-mint helpers reachable for unit
tests.

Naming follows the orchestrator-helper convention codified in
``tests/unit/test_application_service_naming.py``: helper files
sharing an orchestrator's prefix (``image_job_*.py``) are
allowed to live next to ``image_job_application_service.py``
provided they never host an ``ApplicationService`` class. The
file is registered in ``ORCHESTRATOR_HELPER_FILES`` in the same
PR that introduces it.

Why a sibling helper instead of an internal class:

* The functions take only ``ImageGenerationJob`` / DTO
  primitives, never ``self``. Promoting them to instance
  methods would have invented a dependency on the service for
  callers (tests, projection seam) that do not need the
  state stores.
* Keeping the helpers in a separate file makes
  ``image_job_application_service.py`` responsible for
  orchestration only (submit / get / cancel + side-effect
  mirrors), which matches the "one file = one responsibility"
  rule of the layered architecture doc.

The module deliberately does **not** import the registry /
queue / Redis collaborators; it is a passive translator
between the domain model and the application DTOs.
"""

from __future__ import annotations

import uuid
from dataclasses import asdict
from typing import Any

from stabledge_mh.application.dto.image_job import (
    ImageJobDetailDTO,
    ImageJobSubmitResultDTO,
)
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob


def new_job_id() -> str:
    """Generate a hub-side UUID4 job id.

    Kept here (not the domain model) because the id mint is an
    application-layer concern: the domain model accepts any
    string and does not own the choice of id-shape.
    """

    return str(uuid.uuid4())


def identity_matches(job: ImageGenerationJob, billing_identity: BillingIdentity) -> bool:
    """Return True iff the billing identity matches the row's owner.

    Used by :meth:`ImageJobApplicationService.get_detail` and
    :meth:`ImageJobApplicationService.request_cancel` to gate
    authorisation. All three fields must match because:

    * ``caller_service`` pins which upstream service submitted
      the job; another service must not read it via the same
      job id.
    * ``user_uuid`` / ``company_uuid`` pin the billable entity;
      a different user under the same service is still
      unauthorised.

    Compares as plain strings (no case folding) because both
    columns are stored normalised through
    :class:`BillingIdentity.__post_init__`.
    """

    return (
        job.caller_service == billing_identity.caller_service
        and job.user_uuid == billing_identity.user_uuid
        and job.company_uuid == billing_identity.company_uuid
    )


def submit_result_from_job(job: ImageGenerationJob, *, deduped: bool) -> ImageJobSubmitResultDTO:
    """Project a persisted job row onto the submit result DTO.

    The application service hands this DTO to the API layer; the
    API layer is responsible for the further projection onto the
    wire-facing ``task_id`` shape (see
    ``app/api/v1/_image_job_projection.py``).
    """

    return ImageJobSubmitResultDTO(
        job_id=job.job_id,
        status=job.status,
        deduped=deduped,
        kind=job.kind,
        trace_id=job.trace_id,
        request_id=job.request_id,
        queued_at_ms=job.queued_at_ms,
    )


def detail_from_job(job: ImageGenerationJob) -> ImageJobDetailDTO:
    """Project a persisted job row onto the detail DTO.

    Mirrors :func:`submit_result_from_job` but carries the full
    snapshot fields the polling API needs (request / result /
    error / lifecycle timestamps).
    """

    return ImageJobDetailDTO(
        job_id=job.job_id,
        kind=job.kind,
        status=job.status,
        trace_id=job.trace_id,
        request_id=job.request_id,
        model_id=job.model_id,
        provider=job.provider,
        provider_model_name=job.provider_model_name,
        user_uuid=job.user_uuid,
        company_uuid=job.company_uuid,
        caller_service=job.caller_service,
        idempotency_key=job.idempotency_key,
        attempt_no=job.attempt_no,
        max_attempts=job.max_attempts,
        record_id=job.record_id,
        queued_at_ms=job.queued_at_ms,
        started_at_ms=job.started_at_ms,
        finished_at_ms=job.finished_at_ms,
        gmt_create_ms=job.gmt_create_ms,
        gmt_modified_ms=job.gmt_modified_ms,
        error_code=job.error_code,
        error_message=job.error_message,
        http_status_code=job.http_status_code,
        result=(dict(job.result_snapshot) if job.result_snapshot else None),
        request=dict(job.request_snapshot),
    )


def job_to_dict(job: ImageGenerationJob) -> dict[str, Any]:
    """Render a job row into a primitive dict for ad-hoc logging.

    Kept module-private (not part of ``__all__`` of the
    application service) because callers should normally
    project onto the DTOs instead; logging is the one
    legitimate use case.
    """

    payload = asdict(job)
    payload["status"] = job.status.value
    payload["kind"] = job.kind.value
    return payload


__all__ = [
    "detail_from_job",
    "identity_matches",
    "job_to_dict",
    "new_job_id",
    "submit_result_from_job",
]
