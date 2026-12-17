"""Side-effect helpers for :mod:`image_job_application_service`."""

from __future__ import annotations

import logging

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob
from stabledge_mh.infra.job_queue import (
    ImageJobIdempotencyStore,
    ImageJobStatusStore,
)
from stabledge_mh.repo.image_generation_job_repository import ImageGenerationJobRepository


async def finalize_orphaned_submission(
    *,
    logger: logging.Logger,
    job_repository: ImageGenerationJobRepository,
    status_store: ImageJobStatusStore,
    hot_status_ttl_seconds: int,
    job: ImageGenerationJob,
    now_ms: int,
    exc: BaseException,
) -> None:
    try:
        await job_repository.mark_failed(
            job_id=job.job_id,
            error_code=ErrorCodeEnum.IMAGE_JOB_QUEUE_UNAVAILABLE.value,
            error_message=(
                "image job queue publish failed during submit; "
                f"cause={exc.__class__.__name__}: {exc}"
            ),
            http_status_code=503,
            finished_at_ms=now_ms,
            now_ms=now_ms,
            provider=job.provider,
            provider_model_name=job.provider_model_name,
        )
    except Exception:  # noqa: BLE001
        logger.exception(
            "image_job submit orphan-mark-failed-failure job_id=%s trace_id=%s",
            job.job_id,
            job.trace_id,
        )
    await safe_set_hot_status(
        logger=logger,
        status_store=status_store,
        hot_status_ttl_seconds=hot_status_ttl_seconds,
        job_id=job.job_id,
        status=ImageJobStatusEnum.FAILED,
        updated_at_ms=now_ms,
        attempt_no=job.attempt_no,
        error_code=ErrorCodeEnum.IMAGE_JOB_QUEUE_UNAVAILABLE.value,
        log_kind="terminal",
        trace_id=job.trace_id,
    )
    logger.error(
        "image_job submit queue-publish-failed job_id=%s trace_id=%s caller_service=%s cause=%s",
        job.job_id,
        job.trace_id,
        job.caller_service,
        exc.__class__.__name__,
    )


async def safe_set_hot_status(
    *,
    logger: logging.Logger,
    status_store: ImageJobStatusStore,
    hot_status_ttl_seconds: int,
    job_id: str,
    status: ImageJobStatusEnum,
    updated_at_ms: int,
    attempt_no: int,
    error_code: str | None = None,
    log_kind: str,
    trace_id: str | None = None,
) -> None:
    try:
        await status_store.set_status(
            job_id=job_id,
            status=status,
            updated_at_ms=updated_at_ms,
            ttl_seconds=hot_status_ttl_seconds,
            attempt_no=attempt_no,
            error_code=error_code,
        )
    except Exception:  # noqa: BLE001
        logger.warning(
            "image_job submit %s-hot-status-failed job_id=%s trace_id=%s",
            log_kind,
            job_id,
            trace_id,
            exc_info=True,
        )


async def safe_remember_idempotency(
    *,
    logger: logging.Logger,
    idempotency_store: ImageJobIdempotencyStore,
    idempotency_ttl_seconds: int,
    caller_service: str,
    idempotency_key: str,
    job_id: str,
) -> None:
    try:
        await idempotency_store.remember(
            caller_service=caller_service,
            idempotency_key=idempotency_key,
            job_id=job_id,
            ttl_seconds=idempotency_ttl_seconds,
        )
    except Exception:  # noqa: BLE001
        logger.warning(
            "image_job submit idempotency-cache-failed caller_service=%s job_id=%s",
            caller_service,
            job_id,
            exc_info=True,
        )


__all__ = [
    "finalize_orphaned_submission",
    "safe_remember_idempotency",
    "safe_set_hot_status",
]
