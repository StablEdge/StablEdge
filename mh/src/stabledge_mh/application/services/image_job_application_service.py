"""Application service for the asynchronous image job surface.

This module owns the three orchestration paths the HTTP layer
needs:

* :meth:`ImageJobApplicationService.submit` -- create one PG row,
  publish to the Redis queue, mirror the hot status, and remember
  the idempotency key.
* :meth:`ImageJobApplicationService.get_detail` -- read the row
  from PG (Redis is checked first for hot status but the
  authoritative answer always comes from PG so the request snapshot
  / result snapshot are visible).
* :meth:`ImageJobApplicationService.request_cancel` -- set the
  cancel flag for a non-terminal job; transition a ``queued`` row
  straight to ``canceled`` because no worker can have started it.

The service deliberately keeps the worker out of this graph: the
worker has its own service-equivalent that drives the running
state transitions and the provider call. Splitting the two
collaborators keeps the FastAPI route imports light and lets the
worker run as a separate process without dragging in HTTP-layer
modules.

All collaborators are injected through interfaces so:

* unit tests can substitute the in-memory job repository and the
  in-memory job-queue fakes,
* the production composition root can swap Redis URLs / consumer
  groups without modifying the service,
* the API layer cannot accidentally reach past the service into
  Redis or PG.
"""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone

from fastapi import status as http_status

from stabledge_mh.application.commands.image_job_submit_command import ImageJobSubmitCommand
from stabledge_mh.application.dto.image_job import (
    ImageJobCancelResultDTO,
    ImageJobDetailDTO,
    ImageJobSubmitResultDTO,
)
from stabledge_mh.application.services.image_job_helpers import (
    detail_from_job as _detail_from_job,
)
from stabledge_mh.application.services.image_job_helpers import (
    identity_matches as _identity_matches,
)
from stabledge_mh.application.services.image_job_helpers import (
    new_job_id as _new_job_id,
)
from stabledge_mh.application.services.image_job_helpers import (
    submit_result_from_job as _submit_result_from_job,
)
from stabledge_mh.application.services.image_job_side_effects import (
    finalize_orphaned_submission as _finalize_orphaned_submission,
)
from stabledge_mh.application.services.image_job_side_effects import (
    safe_remember_idempotency as _safe_remember_idempotency,
)
from stabledge_mh.application.services.image_job_side_effects import (
    safe_set_hot_status as _safe_set_hot_status,
)
from stabledge_mh.application.services.image_size_routing import (
    ImageSizeRouteDecision,
    ImageSizeRouter,
    ImageSizeRouteRequest,
)
from stabledge_mh.config.constants import (
    IMAGE_JOB_EXTRA_ROUTE_REASON,
    IMAGE_JOB_EXTRA_ROUTED_FROM_MODEL_ID,
    IMAGE_JOB_LOGGER,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.image_job_kind_enum import kind_to_route_capability
from stabledge_mh.domain.enums.image_job_status_enum import (
    ImageJobStatusEnum,
    is_terminal,
)
from stabledge_mh.domain.enums.route_capability_enum import RouteCapabilityEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.domain.models.image_pricing_lock import ImagePricingLock
from stabledge_mh.infra.job_queue import (
    ImageJobCancelStore,
    ImageJobIdempotencyStore,
    ImageJobQueue,
    ImageJobStatusStore,
)
from stabledge_mh.repo.image_generation_job_repository import (
    ImageGenerationJobRepository,
)
from stabledge_mh.services.image_model_registry_service import ImageModelRegistryService
from stabledge_mh.services.image_pricing_lock_resolver import ImagePricingLockResolver

logger = logging.getLogger(IMAGE_JOB_LOGGER)

# 0.4.5 grep-able event name (first token of the INFO line) emitted when
# a submission is routed to another model by a size rule.
EVENT_IMAGE_LARGE_SIZE_ROUTED: str = "image_large_size_routed"


def _now_ms() -> int:
    return int(time.time() * 1000)


class ImageJobApplicationService:
    """Submit / read / cancel orchestrator for asynchronous image jobs."""

    def __init__(
        self,
        *,
        job_repository: ImageGenerationJobRepository,
        job_queue: ImageJobQueue,
        status_store: ImageJobStatusStore,
        cancel_store: ImageJobCancelStore,
        idempotency_store: ImageJobIdempotencyStore,
        model_registry: ImageModelRegistryService,
        hot_status_ttl_seconds: int,
        cancel_ttl_seconds: int,
        idempotency_ttl_seconds: int,
        default_max_attempts: int = 1,
        pricing_lock_resolver: ImagePricingLockResolver | None = None,
        size_router: ImageSizeRouter | None = None,
    ) -> None:
        self._job_repository = job_repository
        self._job_queue = job_queue
        self._status_store = status_store
        self._cancel_store = cancel_store
        self._idempotency_store = idempotency_store
        self._model_registry = model_registry
        self._hot_status_ttl_seconds = hot_status_ttl_seconds
        self._cancel_ttl_seconds = cancel_ttl_seconds
        self._idempotency_ttl_seconds = idempotency_ttl_seconds
        self._default_max_attempts = max(1, int(default_max_attempts))
        # ``None`` disables submit-time pricing locks (logging billing
        # backend / no PG): jobs keep live pricing at completion.
        self._pricing_lock_resolver = pricing_lock_resolver
        # 0.4.5: ``None`` disables configuration-driven size routing.
        self._size_router = size_router

    async def _plan_size_route(
        self,
        *,
        command: ImageJobSubmitCommand,
        source: ImageModelConfig,
        capability: RouteCapabilityEnum,
    ) -> ImageSizeRouteDecision | None:
        """Run the size router; any router failure means "do not route"."""
        if self._size_router is None:
            return None
        try:
            decision = await self._size_router.plan(
                source=source,
                request=ImageSizeRouteRequest.from_snapshot(
                    command.request_snapshot or {},
                    capability=capability,
                ),
                trace_id=command.trace_id,
                request_id=command.request_id,
            )
        except Exception as exc:  # noqa: BLE001 - routing is best-effort
            logger.warning(
                "image size routing failed; submitting to the requested model "
                "model_id=%s error=%s trace_id=%s request_id=%s",
                command.model_id,
                exc.__class__.__name__,
                command.trace_id,
                command.request_id,
            )
            return None
        return decision if decision.routed else None

    async def _resolve_pricing_lock(
        self,
        *,
        command: ImageJobSubmitCommand,
        provider: str,
        provider_model_name: str,
        now_ms: int,
    ) -> ImagePricingLock | None:
        """Lock the user-side pricing rule active at submit time.

        Returns ``None`` (no lock -> live pricing at completion) when
        locking is disabled or the lookup itself fails; a pricing-store
        outage must not reject an otherwise valid submission.
        """
        if self._pricing_lock_resolver is None:
            return None
        try:
            return await self._pricing_lock_resolver.resolve(
                provider=provider,
                provider_model_name=provider_model_name,
                locked_at=datetime.fromtimestamp(now_ms / 1000, tz=timezone.utc),
                trace_id=command.trace_id,
                request_id=command.request_id,
            )
        except Exception as exc:  # noqa: BLE001 - degrade to live pricing
            logger.warning(
                "image job pricing lock lookup failed; job keeps live pricing "
                "model_id=%s provider=%s error=%s trace_id=%s request_id=%s",
                command.model_id,
                provider,
                exc.__class__.__name__,
                command.trace_id,
                command.request_id,
            )
            return None

    # ------------------------------------------------------------------
    # submit
    # ------------------------------------------------------------------
    async def submit(self, command: ImageJobSubmitCommand) -> ImageJobSubmitResultDTO:
        """Persist a new job row and enqueue it for the worker.

        Validates the requested model + capability up-front so the
        caller sees ``MODEL_NOT_FOUND`` as a synchronous error
        rather than as a failed worker run. Two synchronous gates:

        1. The model id must exist in the registry (YAML / SQL
           merged view). Otherwise ``MODEL_NOT_FOUND`` is raised
           directly by the registry.
        2. The resolved model must declare the
           :class:`RouteCapabilityEnum` matching
           ``command.kind``. A submission to
           ``/v1/image/edits`` against a model whose
           ``capabilities`` only contains
           ``IMAGE_GENERATION`` therefore fails fast with HTTP
           400, instead of producing a ``queued`` row that the
           worker / adapter would later reject with HTTP 501
           (``CAPABILITY_NOT_IMPLEMENTED``). Without this gate
           the user only learns about the misconfiguration on the
           next polling round, which is strictly worse UX.

        Idempotency is enforced in two layers: Redis short-circuits
        common retries, and PG's unique index catches anything that
        slipped past Redis (cache eviction, cross-process race).
        """
        # Idempotency short-circuit MUST happen before model/capability
        # validation. A retry for a previously accepted submission
        # should still return the original task even if registry YAML
        # changed in between retries.
        if command.idempotency_key:
            cached_job_id = await self._idempotency_store.get_job_id(
                caller_service=command.billing_identity.caller_service,
                idempotency_key=command.idempotency_key,
            )
            if cached_job_id is not None:
                existing = await self._job_repository.get_by_job_id(cached_job_id)
                if existing is not None:
                    return _submit_result_from_job(existing, deduped=True)
            existing = await self._job_repository.find_by_idempotency(
                caller_service=command.billing_identity.caller_service,
                idempotency_key=command.idempotency_key,
            )
            if existing is not None:
                # Repopulate the cache so the next retry stays hot.
                await self._idempotency_store.remember(
                    caller_service=command.billing_identity.caller_service,
                    idempotency_key=command.idempotency_key,
                    job_id=existing.job_id,
                    ttl_seconds=self._idempotency_ttl_seconds,
                )
                return _submit_result_from_job(existing, deduped=True)

        # Resolves the model + provider; raises ValidationException
        # on missing models, surfacing the failure synchronously.
        model = await self._model_registry.get_model_config(command.model_id)

        # Synchronous capability gate. Same MODEL_NOT_FOUND error
        # code as the missing-model branch so both shapes of
        # ``misconfigured model`` collapse onto a single 400 the
        # client must repair; the message disambiguates between
        # ``id does not exist`` and ``id exists but lacks the
        # requested capability`` so operators can diagnose without
        # diffing logs against the YAML catalog.
        required_capability = kind_to_route_capability(command.kind)
        if required_capability not in model.capabilities:
            raise ValidationException(
                message=(
                    f"image model '{command.model_id}' does not declare the "
                    f"'{required_capability.value}' capability required by "
                    f"'{command.kind.value}' submission"
                ),
                code=ErrorCodeEnum.MODEL_NOT_FOUND,
                status_code=http_status.HTTP_400_BAD_REQUEST,
            )

        resolved_max_attempts = (
            command.max_attempts
            if command.max_attempts is not None and command.max_attempts > 0
            else self._default_max_attempts
        )

        # 0.4.5 configuration-driven size routing. Decided here -- after
        # the source capability gate, before the pricing lock -- so the
        # job row, the pricing lock and the worker all use the target.
        # ``request_snapshot`` keeps the caller's original ``model``.
        job_model_id = command.model_id
        job_extra = dict(command.extra)
        route = await self._plan_size_route(
            command=command,
            source=model,
            capability=required_capability,
        )
        if route is not None and route.target is not None:
            model = route.target
            job_model_id = route.target.model_id
            job_extra[IMAGE_JOB_EXTRA_ROUTED_FROM_MODEL_ID] = command.model_id
            job_extra[IMAGE_JOB_EXTRA_ROUTE_REASON] = route.route_reason

        now_ms = _now_ms()
        pricing_lock = await self._resolve_pricing_lock(
            command=command,
            provider=model.provider.value,
            provider_model_name=model.provider_model_name,
            now_ms=now_ms,
        )
        job = ImageGenerationJob(
            job_id=_new_job_id(),
            trace_id=command.trace_id,
            request_id=command.request_id,
            kind=command.kind,
            status=ImageJobStatusEnum.QUEUED,
            model_id=job_model_id,
            user_uuid=command.billing_identity.user_uuid,
            company_uuid=command.billing_identity.company_uuid,
            caller_service=command.billing_identity.caller_service,
            request_snapshot=dict(command.request_snapshot),
            queued_at_ms=now_ms,
            gmt_create_ms=now_ms,
            gmt_modified_ms=now_ms,
            provider=model.provider.value,
            provider_model_name=model.provider_model_name,
            idempotency_key=command.idempotency_key,
            max_attempts=resolved_max_attempts,
            extra=job_extra,
            locked_pricing_id=(pricing_lock.pricing_id if pricing_lock is not None else None),
            pricing_locked_at_ms=(now_ms if pricing_lock is not None else None),
        )
        if route is not None and route.target is not None:
            logger.info(
                EVENT_IMAGE_LARGE_SIZE_ROUTED + " task_id=%s trace_id=%s request_id=%s "
                "from_model_id=%s to_model_id=%s provider=%s provider_model=%s "
                "canonical_size=%s pixels=%s min_pixels=%s route_reason=%s",
                job.job_id,
                command.trace_id,
                command.request_id,
                command.model_id,
                job_model_id,
                model.provider.value,
                model.provider_model_name,
                route.canonical_size,
                route.pixels,
                route.rule.min_pixels if route.rule is not None else "-",
                route.route_reason,
            )

        try:
            stored = await self._job_repository.create(job)
        except ValueError:
            # Race lost: another submission persisted the idempotent
            # row between our cache read and our insert. The repo
            # protocol uses ValueError for both duplicate ``job_id``
            # and duplicate idempotency-key collisions; we
            # reconfirm the path here.
            if command.idempotency_key:
                existing = await self._job_repository.find_by_idempotency(
                    caller_service=command.billing_identity.caller_service,
                    idempotency_key=command.idempotency_key,
                )
                if existing is not None:
                    await _safe_remember_idempotency(
                        logger=logger,
                        idempotency_store=self._idempotency_store,
                        idempotency_ttl_seconds=self._idempotency_ttl_seconds,
                        caller_service=command.billing_identity.caller_service,
                        idempotency_key=command.idempotency_key,
                        job_id=existing.job_id,
                    )
                    return _submit_result_from_job(existing, deduped=True)
            raise

        # Enqueue first because failure here is the only thing that
        # can leave the row orphaned -- if Redis is unreachable the
        # PG row must be flipped to ``failed`` so reconciliation and
        # the caller see a consistent terminal state.
        try:
            message_id = await self._job_queue.publish(
                job_id=stored.job_id,
                trace_id=stored.trace_id,
                enqueued_at_ms=stored.queued_at_ms,
            )
        except Exception as exc:  # noqa: BLE001 - intentional broad catch
            await _finalize_orphaned_submission(
                logger=logger,
                job_repository=self._job_repository,
                status_store=self._status_store,
                hot_status_ttl_seconds=self._hot_status_ttl_seconds,
                job=stored,
                now_ms=_now_ms(),
                exc=exc,
            )
            raise ValidationException(
                message=(
                    "image job queue is unavailable; please retry. "
                    f"(job_id={stored.job_id} cause={exc.__class__.__name__})"
                ),
                code=ErrorCodeEnum.IMAGE_JOB_QUEUE_UNAVAILABLE,
                status_code=http_status.HTTP_503_SERVICE_UNAVAILABLE,
            ) from exc

        # The hot status mirror and the idempotency cache are
        # best-effort: PG is the source of truth and the worker /
        # API will rebuild the cache on the next poll, so a Redis
        # blip here must not roll back the just-enqueued message.
        await _safe_set_hot_status(
            logger=logger,
            status_store=self._status_store,
            hot_status_ttl_seconds=self._hot_status_ttl_seconds,
            job_id=stored.job_id,
            status=stored.status,
            updated_at_ms=stored.gmt_modified_ms,
            attempt_no=stored.attempt_no,
            log_kind="initial",
            trace_id=stored.trace_id,
        )
        if stored.idempotency_key:
            await _safe_remember_idempotency(
                logger=logger,
                idempotency_store=self._idempotency_store,
                idempotency_ttl_seconds=self._idempotency_ttl_seconds,
                caller_service=stored.caller_service,
                idempotency_key=stored.idempotency_key,
                job_id=stored.job_id,
            )

        logger.info(
            "image_job submit job_id=%s trace_id=%s request_id=%s kind=%s "
            "model_id=%s caller_service=%s message_id=%s",
            stored.job_id,
            stored.trace_id,
            stored.request_id,
            stored.kind.value,
            stored.model_id,
            stored.caller_service,
            message_id,
        )

        return _submit_result_from_job(stored, deduped=False)

    # ------------------------------------------------------------------
    # get
    # ------------------------------------------------------------------
    async def get_detail(
        self,
        *,
        job_id: str,
        billing_identity: BillingIdentity,
    ) -> ImageJobDetailDTO:
        """Return the full job snapshot keyed by ``job_id``.

        The hot status hash is checked first so the caller does not
        wait on PG for the simple "is it done yet?" answer. PG is
        always consulted before returning so the response snapshot
        / request snapshot stays available.

        The submitter's billing identity (``user_uuid``,
        ``company_uuid``, ``caller_service``) is compared against
        the row's stored identity. A mismatch is surfaced as
        ``IMAGE_JOB_NOT_FOUND`` -- not ``403`` -- so callers cannot
        probe for the existence of someone else's job id.
        """
        job = await self._job_repository.get_by_job_id(job_id)
        if job is None or not _identity_matches(job, billing_identity):
            raise ValidationException(
                message=f"image job not found for job_id='{job_id}'",
                code=ErrorCodeEnum.IMAGE_JOB_NOT_FOUND,
                status_code=http_status.HTTP_404_NOT_FOUND,
            )
        # Refresh the hot status if PG holds a newer snapshot than
        # Redis (race with worker writes is benign; the worst case
        # is a slightly stale poll that the next refresh fixes).
        hot = await self._status_store.get_status(job_id=job.job_id)
        if hot is None or hot.updated_at_ms < job.gmt_modified_ms:
            await _safe_set_hot_status(
                logger=logger,
                status_store=self._status_store,
                hot_status_ttl_seconds=self._hot_status_ttl_seconds,
                job_id=job.job_id,
                status=job.status,
                updated_at_ms=job.gmt_modified_ms,
                attempt_no=job.attempt_no,
                error_code=job.error_code,
                log_kind="terminal",
                trace_id=job.trace_id,
            )
        return _detail_from_job(job)

    # ------------------------------------------------------------------
    # cancel
    # ------------------------------------------------------------------
    async def request_cancel(
        self,
        *,
        job_id: str,
        billing_identity: BillingIdentity,
    ) -> ImageJobCancelResultDTO:
        """Best-effort cancellation of a running / queued job.

        For ``queued`` jobs the row is transitioned directly to
        ``canceled`` because no worker can be running yet. For
        ``running`` jobs the cancel flag is set and the worker is
        expected to observe it at its next checkpoint (between
        provider attempts, before the billing write). Already-
        terminal jobs are no-ops.

        Authorization: only the submitter (matching
        ``(caller_service, user_uuid, company_uuid)`` on the row)
        may cancel. Mismatches return ``IMAGE_JOB_NOT_FOUND`` to
        avoid leaking job-id existence to unauthorised callers.
        """
        job = await self._job_repository.get_by_job_id(job_id)
        if job is None or not _identity_matches(job, billing_identity):
            raise ValidationException(
                message=f"image job not found for job_id='{job_id}'",
                code=ErrorCodeEnum.IMAGE_JOB_NOT_FOUND,
                status_code=http_status.HTTP_404_NOT_FOUND,
            )
        if is_terminal(job.status):
            return ImageJobCancelResultDTO(
                job_id=job.job_id,
                status=job.status,
                cancel_requested=False,
            )

        now_ms = _now_ms()
        await self._cancel_store.request_cancel(
            job_id=job.job_id,
            ttl_seconds=self._cancel_ttl_seconds,
        )
        if job.status is ImageJobStatusEnum.QUEUED:
            updated = await self._job_repository.mark_canceled(
                job_id=job.job_id,
                finished_at_ms=now_ms,
                now_ms=now_ms,
            )
            await _safe_set_hot_status(
                logger=logger,
                status_store=self._status_store,
                hot_status_ttl_seconds=self._hot_status_ttl_seconds,
                job_id=updated.job_id,
                status=updated.status,
                updated_at_ms=updated.gmt_modified_ms,
                attempt_no=updated.attempt_no,
                log_kind="terminal",
                trace_id=updated.trace_id,
            )
            logger.info(
                "image_job cancel-queued job_id=%s trace_id=%s",
                updated.job_id,
                updated.trace_id,
            )
            return ImageJobCancelResultDTO(
                job_id=updated.job_id,
                status=updated.status,
                cancel_requested=True,
            )

        logger.info(
            "image_job cancel-requested job_id=%s trace_id=%s status=%s",
            job.job_id,
            job.trace_id,
            job.status.value,
        )
        return ImageJobCancelResultDTO(
            job_id=job.job_id,
            status=job.status,
            cancel_requested=True,
        )


__all__ = ["ImageJobApplicationService"]
