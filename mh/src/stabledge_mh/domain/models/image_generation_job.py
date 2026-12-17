"""Domain model for an asynchronous image generation / edit task.

The async submission surface accepts ``POST /v1/image/generations``
and ``POST /v1/image/edits`` (returning ``202 Accepted`` + ``task_id``),
persists a row in ``image_generation_job``, enqueues the row's id
onto Redis Streams, and lets a separate worker process the
provider call. This dataclass is the in-memory shape exchanged
between the API layer, the repository, and the worker.

Externally the public identifier is ``task_id`` and the URL space
lives under ``/v1/image/tasks/{task_id}``. The class and attribute
names keep the internal ``job`` naming because:

* the PG table is ``image_generation_job``;
* Redis streams / status hashes use ``job_id`` as the field name;
* renaming the domain layer to "task" would create a churn-heavy
  rename across the worker, repository, and DTOs without any
  external benefit.

The projection layer (``app.api.v1._image_job_projection``) is the
single seam where the internal ``job_id`` flips to the public
``task_id`` on the wire.

The dataclass is intentionally a thin projection of the SQL row so
the repository can move data both ways without an extra mapper.
Identity (`job_id`, `trace_id`, `request_id`) is generated at submit
time and treated as immutable once persisted; lifecycle fields
(`status`, `attempt_no`, timestamps, error fields, result) mutate
over the job's lifetime through dedicated repository methods.

Why we keep a stored ``request_snapshot`` even though the worker
could re-resolve everything from the model registry / settings:

* The worker may run after a YAML / Redis / DB config change. To
  guarantee that "what the caller asked for" survives those
  changes, we persist the exact request payload the API received.
* Replay / forensic queries (e.g. "which user submitted this prompt
  at $t$?") only need to read PG, never Redis.

The result snapshot mirrors the
:class:`ImageGenerationResponse` wire shape verbatim so callers
polling ``GET /v1/image/tasks/{task_id}`` receive the same image
fields the now-removed synchronous handlers used to return.
Storing it as JSON avoids introducing a child table for an
insert-only history blob.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.enums.image_job_kind_enum import ImageJobKindEnum
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum


@dataclass(slots=True)
class ImageGenerationJob:
    """One persisted asynchronous image generation / edit job.

    :ivar job_id: hub-side UUID (string). Primary user-facing identifier
        returned by the submit API and required by status / cancel
        endpoints. Distinct from any provider request id.
    :ivar trace_id: distributed trace identifier echoed from the
        submit request envelope.
    :ivar request_id: per-submission identifier echoed from the submit
        request envelope.
    :ivar kind: discriminator selecting generation vs edit semantics.
    :ivar status: lifecycle status (queued / running / succeeded /
        failed / canceled).
    :ivar model_id: client-supplied model slug.
    :ivar provider: provider that owns ``model_id``. Populated at
        submit time when the registry resolves cleanly; the worker
        re-resolves and overwrites if necessary so the audit trail
        reflects the actual provider that served the call.
    :ivar provider_model_name: vendor-side model name.
    :ivar request_snapshot: serialised submit request body (the raw
        Pydantic dict) plus identity headers. Workers reconstruct
        the application command from this snapshot.
    :ivar result_snapshot: serialised success response body (mirrors
        :class:`ImageGenerationResponse`). ``None`` until the job
        succeeds.
    :ivar error_code: machine-readable failure code. ``None`` until
        the job fails.
    :ivar error_message: human-readable failure explanation. ``None``
        until the job fails.
    :ivar http_status_code: HTTP status that the synchronous route
        would have returned for the same failure (so monitoring
        dashboards parse one set of codes).
    :ivar user_uuid: caller user UUID from the P1.5 billing identity
        triple.
    :ivar company_uuid: caller company UUID from the P1.5 billing
        identity triple.
    :ivar caller_service: caller service identifier from the P1.5
        billing identity triple.
    :ivar idempotency_key: optional ``Idempotency-Key`` header
        captured at submit time; scoped together with
        ``caller_service`` so two different upstream services may
        legitimately reuse the same raw key.
    :ivar attempt_no: incremented by the worker on each provider
        invocation. Starts at 0; the first successful or terminal
        attempt sets it to 1.
    :ivar max_attempts: maximum number of provider invocations the
        worker may consume for this job. Defaults to 1 (no retry)
        because the synchronous code path already runs its own
        credential-failover loop; surfacing async retries would
        double-count attempts.
    :ivar record_id: ``image_generation_record.record_id`` produced
        by the OSS persist step. ``None`` when OSS persistence is
        disabled or the job has not succeeded yet.
    :ivar queued_at_ms: unix-ms timestamp the row was enqueued.
    :ivar started_at_ms: unix-ms timestamp the worker first marked
        the row ``running``.
    :ivar finished_at_ms: unix-ms timestamp the row reached a
        terminal state.
    :ivar gmt_create_ms: row creation timestamp (unix-ms).
    :ivar gmt_modified_ms: row last-modified timestamp (unix-ms).
    :ivar locked_pricing_id: ``pricing.id`` locked at submit for the
        user-side charge (``None`` = no active rule at submit).
    :ivar pricing_locked_at_ms: unix-ms instant the lock was taken;
        ``None`` for jobs submitted without a lock.
    """

    job_id: str
    trace_id: str
    request_id: str
    kind: ImageJobKindEnum
    status: ImageJobStatusEnum
    model_id: str
    user_uuid: str
    company_uuid: str
    caller_service: str
    request_snapshot: dict[str, Any]
    queued_at_ms: int
    gmt_create_ms: int
    gmt_modified_ms: int
    provider: str | None = None
    provider_model_name: str | None = None
    result_snapshot: dict[str, Any] | None = None
    error_code: str | None = None
    error_message: str | None = None
    http_status_code: int | None = None
    idempotency_key: str | None = None
    attempt_no: int = 0
    max_attempts: int = 1
    record_id: str | None = None
    started_at_ms: int | None = None
    finished_at_ms: int | None = None
    extra: dict[str, Any] = field(default_factory=dict)
    # Pricing lock taken at submit (alembic 0011). ``pricing_locked_at_ms``
    # NULL = legacy job / locking disabled -> live pricing at completion.
    # ``locked_pricing_id`` NULL with a lock time = no active user-side
    # rule at submit -> the job is not billed on the user side.
    locked_pricing_id: int | None = None
    pricing_locked_at_ms: int | None = None


__all__ = ["ImageGenerationJob"]
