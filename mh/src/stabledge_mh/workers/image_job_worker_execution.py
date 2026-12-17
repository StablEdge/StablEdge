"""Provider-attempt execution helper for :mod:`image_job_worker`."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Protocol

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob
from stabledge_mh.infra.job_queue import ImageJobCancelStore, ImageJobStatusStore
from stabledge_mh.repo.image_generation_job_repository import ImageGenerationJobRepository
from stabledge_mh.workers import image_job_worker_shared as shared
from stabledge_mh.workers.image_job_worker_shared import WorkerOutcome


class _GenerationServiceLike(Protocol):
    async def create(self, _command: object) -> object: ...


_UPSTREAM_ERROR_LOG_MAX_CHARS = 1500


def _compact_upstream_error(upstream_error: object) -> str:
    if not upstream_error:
        return "-"
    try:
        text = json.dumps(upstream_error, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        text = str(upstream_error)
    return text[:_UPSTREAM_ERROR_LOG_MAX_CHARS]


class ImageJobWorkerExecution:
    """Encapsulates provider call + terminal state transitions."""

    def __init__(
        self,
        *,
        settings: object,
        logger: logging.Logger,
        job_repository: ImageGenerationJobRepository,
        status_store: ImageJobStatusStore,
        cancel_store: ImageJobCancelStore,
        image_generation_service: _GenerationServiceLike,
    ) -> None:
        self._settings = settings
        self._logger = logger
        self._job_repository = job_repository
        self._status_store = status_store
        self._cancel_store = cancel_store
        self._image_generation_service = image_generation_service

    async def safe_set_status(
        self,
        *,
        job_id: str,
        status: ImageJobStatusEnum,
        updated_at_ms: int,
        attempt_no: int,
        error_code: str | None = None,
    ) -> None:
        try:
            await self._status_store.set_status(
                job_id=job_id,
                status=status,
                updated_at_ms=updated_at_ms,
                ttl_seconds=self._settings.image_job_hot_status_ttl_seconds,
                attempt_no=attempt_no,
                error_code=error_code,
            )
        except Exception:  # noqa: BLE001
            self._logger.warning(
                "image_job_worker hot-status-update-failed job_id=%s status=%s",
                job_id,
                status.value,
                exc_info=True,
            )

    async def safe_clear_cancel(self, *, job_id: str) -> None:
        try:
            await self._cancel_store.clear(job_id=job_id)
        except Exception:  # noqa: BLE001
            self._logger.warning(
                "image_job_worker cancel-clear-failed job_id=%s",
                job_id,
                exc_info=True,
            )

    async def execute_provider(self, *, job: ImageGenerationJob) -> WorkerOutcome:
        command = shared.command_from_job(job=job)
        timeout_seconds = self._settings.image_job_provider_timeout_seconds
        try:
            result = await asyncio.wait_for(
                self._image_generation_service.create(command),
                timeout=timeout_seconds,
            )
        except asyncio.TimeoutError:
            return await self.finalize_failure(
                job=job,
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                message=(
                    f"image job timed out after {timeout_seconds}s in the "
                    "worker; partial provider work may have completed"
                ),
                http_status_code=504,
            )
        except AppBaseException as exc:
            # 任务行只存对外中性文案；供应商原始 code / message 只进日志，
            # 否则 2026-09-10 这类火山 400 只剩 "rejected the request parameters"。
            self._logger.warning(
                "image_job_worker provider failure job_id=%s trace_id=%s code=%s "
                "status=%s upstream_error=%s",
                job.job_id,
                job.trace_id,
                exc.code,
                exc.status_code,
                _compact_upstream_error(exc.upstream_error),
            )
            return await self.finalize_failure(
                job=job,
                code=exc.code,
                message=exc.message or str(exc),
                http_status_code=exc.status_code,
            )
        except Exception as exc:  # noqa: BLE001
            return await self.finalize_failure(
                job=job,
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                message=f"unexpected worker error: {exc!r}",
                http_status_code=500,
            )

        if await self._cancel_store.is_canceled(job_id=job.job_id):
            await self.finalize_canceled(job=job)
            return WorkerOutcome(
                handled=True,
                status=ImageJobStatusEnum.CANCELED,
                error_code=None,
                duration_ms=0,
            )

        request_model = job.request_snapshot.get("model") or job.model_id
        try:
            result_snapshot = shared.result_to_snapshot(
                result=result,
                request_snapshot=job.request_snapshot,
                request_model_id=request_model,
                trace_id=job.trace_id,
                request_id=job.request_id,
            )
        except Exception as exc:  # noqa: BLE001
            return await self.finalize_failure(
                job=job,
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                message=(
                    f"image job result projection failed in worker: {exc.__class__.__name__}: {exc}"
                ),
                http_status_code=500,
            )

        now = shared.now_ms()
        updated = await self._job_repository.mark_succeeded(
            job_id=job.job_id,
            result_snapshot=result_snapshot,
            finished_at_ms=now,
            now_ms=now,
            record_id=getattr(result, "record_id", None),
            provider=getattr(result, "provider", None),
            provider_model_name=(getattr(result, "model", None) or job.provider_model_name),
        )
        await self.safe_set_status(
            job_id=updated.job_id,
            status=updated.status,
            updated_at_ms=updated.gmt_modified_ms,
            attempt_no=updated.attempt_no,
        )
        await self.safe_clear_cancel(job_id=updated.job_id)
        self._logger.info(
            "image_job_worker success job_id=%s trace_id=%s provider=%s attempt=%d",
            updated.job_id,
            updated.trace_id,
            updated.provider,
            updated.attempt_no,
        )
        return WorkerOutcome(
            handled=True,
            status=updated.status,
            error_code=None,
            duration_ms=0,
        )

    async def finalize_failure(
        self,
        *,
        job: ImageGenerationJob,
        code: str,
        message: str,
        http_status_code: int | None,
    ) -> WorkerOutcome:
        now = shared.now_ms()
        updated = await self._job_repository.mark_failed(
            job_id=job.job_id,
            error_code=code,
            error_message=message,
            http_status_code=http_status_code,
            finished_at_ms=now,
            now_ms=now,
        )
        await self.safe_set_status(
            job_id=updated.job_id,
            status=updated.status,
            updated_at_ms=updated.gmt_modified_ms,
            attempt_no=updated.attempt_no,
            error_code=updated.error_code,
        )
        await self.safe_clear_cancel(job_id=updated.job_id)
        self._logger.warning(
            "image_job_worker failure job_id=%s trace_id=%s code=%s",
            updated.job_id,
            updated.trace_id,
            code,
        )
        return WorkerOutcome(
            handled=True,
            status=updated.status,
            error_code=code,
            duration_ms=0,
        )

    async def finalize_canceled(self, *, job: ImageGenerationJob) -> None:
        now = shared.now_ms()
        updated = await self._job_repository.mark_canceled(
            job_id=job.job_id,
            finished_at_ms=now,
            now_ms=now,
        )
        await self.safe_set_status(
            job_id=updated.job_id,
            status=updated.status,
            updated_at_ms=updated.gmt_modified_ms,
            attempt_no=updated.attempt_no,
        )
        await self.safe_clear_cancel(job_id=updated.job_id)
        self._logger.info(
            "image_job_worker cancel-observed job_id=%s trace_id=%s",
            updated.job_id,
            updated.trace_id,
        )


__all__ = ["ImageJobWorkerExecution"]
