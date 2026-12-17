"""Application service for reading and refreshing video task status."""

from __future__ import annotations

import time
from dataclasses import dataclass, replace
from typing import Callable

from fastapi import status

from stabledge_mh.application.dto.video_task import VideoTaskCancelResultDTO
from stabledge_mh.application.services.video_generation_billing import (
    log_success_persistence_error,
    record_failure,
    record_success,
)
from stabledge_mh.application.services.video_generation_projection import (
    result_raw_usage,
    result_to_snapshot,
)
from stabledge_mh.application.services.video_generation_service import _provider_enum
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.video_generation_result import VideoGenerationResult
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.infra.job_queue import (
    VideoTaskCancelStore,
    VideoTaskCapacityStore,
    VideoTaskStatusStore,
)
from stabledge_mh.repo.video_generation_task_repository import VideoGenerationTaskRepository
from stabledge_mh.repo.video_usage_billing_repository import VideoUsageBillingRepository
from stabledge_mh.services.video_api_key_selector import VideoApiKeySelector
from stabledge_mh.services.video_model_registry_service import VideoModelRegistryService
from stabledge_mh.services.video_oss_persist_service import (
    VideoOssPersistService,
    apply_video_oss_urls,
)
from stabledge_mh.services.video_provider_adapter_router import VideoProviderAdapterRouter


def _default_now_ms() -> int:
    return int(time.time() * 1000)


@dataclass(frozen=True, slots=True)
class VideoProviderResultApplyOutcome:
    """Outcome of applying a provider-pushed task result."""

    task: VideoGenerationTask | None
    applied: bool
    ignored_reason: str | None = None


class VideoTaskApplicationService:
    """Read local task state and refresh unfinished provider tasks."""

    def __init__(
        self,
        *,
        video_model_registry_service: VideoModelRegistryService,
        video_api_key_selector: VideoApiKeySelector,
        video_provider_adapter_router: VideoProviderAdapterRouter,
        video_task_repository: VideoGenerationTaskRepository,
        video_usage_billing_repository: VideoUsageBillingRepository | None = None,
        video_oss_persist_service: VideoOssPersistService | None = None,
        video_cancel_store: VideoTaskCancelStore | None = None,
        video_capacity_store: VideoTaskCapacityStore | None = None,
        video_status_store: VideoTaskStatusStore | None = None,
        refresh_unfinished_on_get: bool = True,
        hot_status_ttl_seconds: int = 86_400,
        cancel_ttl_seconds: int = 86_400,
        now_ms: Callable[[], int] = _default_now_ms,
    ) -> None:
        self._video_model_registry_service = video_model_registry_service
        self._video_api_key_selector = video_api_key_selector
        self._video_provider_adapter_router = video_provider_adapter_router
        self._video_task_repository = video_task_repository
        self._video_usage_billing_repository = video_usage_billing_repository
        self._video_oss_persist_service = video_oss_persist_service
        self._video_cancel_store = video_cancel_store
        self._video_capacity_store = video_capacity_store
        self._video_status_store = video_status_store
        self._refresh_unfinished_on_get = refresh_unfinished_on_get
        self._hot_status_ttl_seconds = hot_status_ttl_seconds
        self._cancel_ttl_seconds = cancel_ttl_seconds
        self._now_ms = now_ms

    async def get_detail(
        self,
        *,
        task_id: str,
        billing_identity: BillingIdentity,
    ) -> VideoGenerationTask:
        task = await self._video_task_repository.get_by_task_id(task_id)
        if task is None or not _same_owner(task, billing_identity):
            raise ValidationException(
                f"video task not found: {task_id}",
                code=ErrorCodeEnum.VIDEO_TASK_NOT_FOUND,
                status_code=status.HTTP_404_NOT_FOUND,
            )
        if task.status.is_terminal():
            return await self._refresh_terminal_asset_urls(task)
        if not task.provider_task_id:
            return task
        if not self._refresh_unfinished_on_get:
            return task

        model = await self._video_model_registry_service.get_model_config(task.model_id)
        provider = _provider_enum(model.provider)
        credentials = await self._video_api_key_selector.select_keys(
            provider,
            model_id=task.model_id,
            provider_model_name=task.provider_model_name,
        )
        adapter = self._video_provider_adapter_router.route_video(provider)
        relay_context = RelayContext(
            trace_id=task.trace_id,
            request_id=task.request_id,
            model_id=task.model_id,
            provider=provider,
            provider_model=task.provider_model_name,
            timeout_seconds=model.timeout_seconds,
        )
        last_retryable_error: RetryableProviderException | None = None
        for credential in credentials:
            try:
                result = await adapter.get_task(
                    provider_task_id=task.provider_task_id,
                    relay_context=relay_context,
                    credential=credential,
                )
                break
            except NonRetryableProviderException as exc:
                raise ProviderException(
                    message=str(exc),
                    code=ErrorCodeEnum(exc.code),
                    status_code=exc.status_code,
                    upstream_error=exc.upstream_error,
                ) from exc
            except RetryableProviderException as exc:
                last_retryable_error = exc
                continue
        else:
            if last_retryable_error is not None:
                raise ProviderException(
                    message=str(last_retryable_error),
                    code=ErrorCodeEnum(last_retryable_error.code),
                    status_code=last_retryable_error.status_code,
                    upstream_error=last_retryable_error.upstream_error,
                ) from last_retryable_error
            raise ProviderException(
                message="no available video provider key",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        return await self._apply_provider_result(task=task, result=result)

    async def apply_provider_result(
        self,
        *,
        provider_task_id: str,
        result: VideoGenerationResult,
    ) -> VideoGenerationTask | None:
        """Apply a provider-pushed task result, used by webhook handlers."""

        outcome = await self.apply_provider_result_with_outcome(
            provider_task_id=provider_task_id,
            result=result,
        )
        return outcome.task

    async def apply_provider_result_with_outcome(
        self,
        *,
        provider_task_id: str,
        result: VideoGenerationResult,
    ) -> VideoProviderResultApplyOutcome:
        """Apply a provider-pushed task result and expose idempotency semantics."""

        task = await self._video_task_repository.get_by_provider_task_id(provider_task_id)
        if task is None:
            return VideoProviderResultApplyOutcome(
                task=None,
                applied=False,
                ignored_reason="not_found",
            )
        if task.status.is_terminal():
            return VideoProviderResultApplyOutcome(
                task=task,
                applied=False,
                ignored_reason="terminal",
            )
        if _is_out_of_order_provider_result(
            current_status=task.status,
            incoming_status=result.status,
        ):
            return VideoProviderResultApplyOutcome(
                task=task,
                applied=False,
                ignored_reason="out_of_order",
            )
        updated = await self._apply_provider_result(task=task, result=result)
        return VideoProviderResultApplyOutcome(task=updated, applied=True)

    async def request_cancel(
        self,
        *,
        task_id: str,
        billing_identity: BillingIdentity,
    ) -> VideoTaskCancelResultDTO:
        """Best-effort cancellation of a queued or running video task.

        Queued tasks are transitioned directly to ``canceled`` because
        no worker should be actively executing them yet. Submitted /
        running tasks receive a cancel flag and are left for the worker
        to observe at its next safe checkpoint. Terminal tasks are
        returned unchanged as a no-op.
        """

        task = await self._video_task_repository.get_by_task_id(task_id)
        if task is None or not _same_owner(task, billing_identity):
            raise ValidationException(
                f"video task not found: {task_id}",
                code=ErrorCodeEnum.VIDEO_TASK_NOT_FOUND,
                status_code=status.HTTP_404_NOT_FOUND,
            )
        if task.status.is_terminal():
            return VideoTaskCancelResultDTO(
                task_id=task.task_id,
                status=task.status,
                cancel_requested=False,
            )

        now_ms = self._now_ms()
        if self._video_cancel_store is not None:
            await self._video_cancel_store.request_cancel(
                task_id=task.task_id,
                ttl_seconds=self._cancel_ttl_seconds,
            )
        if task.status is VideoTaskStatusEnum.QUEUED:
            updated = await self._video_task_repository.mark_canceled(
                task_id=task.task_id,
                finished_at_ms=now_ms,
                now_ms=now_ms,
            )
            if self._video_status_store is not None:
                await self._video_status_store.set_status(
                    task_id=updated.task_id,
                    status=updated.status,
                    updated_at_ms=updated.gmt_modified_ms,
                    ttl_seconds=self._hot_status_ttl_seconds,
                    attempt_count=updated.attempt_count,
                    error_code=updated.error_code,
                )
            return VideoTaskCancelResultDTO(
                task_id=updated.task_id,
                status=updated.status,
                cancel_requested=True,
            )

        return VideoTaskCancelResultDTO(
            task_id=task.task_id,
            status=task.status,
            cancel_requested=True,
        )

    async def refresh_task(self, task: VideoGenerationTask) -> VideoGenerationTask:
        """Refresh one task without an HTTP caller-owner check.

        Before polling upstream, check the cancel flag.  If the user has
        requested cancellation the task is marked ``canceled`` locally and
        no upstream poll call is made — the provider-side operation keeps
        running but the platform stops tracking it.
        """

        if self._video_cancel_store is not None:
            if await self._video_cancel_store.is_canceled(task_id=task.task_id):
                now_ms = self._now_ms()
                updated = await self._video_task_repository.mark_canceled(
                    task_id=task.task_id,
                    finished_at_ms=now_ms,
                    now_ms=now_ms,
                )
                await self._video_cancel_store.clear(task_id=task.task_id)
                return updated

        identity = BillingIdentity(
            user_uuid=task.user_uuid,
            company_uuid=task.company_uuid,
            caller_service=task.caller_service,
        )
        return await self.get_detail(task_id=task.task_id, billing_identity=identity)

    async def _apply_provider_result(
        self,
        *,
        task: VideoGenerationTask,
        result: VideoGenerationResult,
    ) -> VideoGenerationTask:
        model = await self._video_model_registry_service.get_model_config(task.model_id)
        if result.status is VideoTaskStatusEnum.SUCCEEDED:
            if self._video_oss_persist_service is not None:
                try:
                    persist_result = await self._video_oss_persist_service.persist(
                        result=result,
                        trace_id=task.trace_id,
                        request_id=task.request_id,
                    )
                except Exception as exc:
                    raise AppBaseException(
                        code=ErrorCodeEnum.VIDEO_OSS_PERSIST_FAILED.value,
                        message="video OSS persistence failed",
                        status_code=status.HTTP_502_BAD_GATEWAY,
                    ) from exc
                result = apply_video_oss_urls(
                    result=result,
                    persist_result=persist_result,
                )
            try:
                result = await record_success(
                    repository=self._video_usage_billing_repository,
                    task=task,
                    model=model,
                    result=result,
                )
            except Exception as exc:
                log_success_persistence_error(task=task, model=model, exc=exc)
                raise
        elif result.status in {
            VideoTaskStatusEnum.FAILED,
            VideoTaskStatusEnum.CANCELED,
            VideoTaskStatusEnum.EXPIRED,
        }:
            await record_failure(
                repository=self._video_usage_billing_repository,
                task=task,
                model=model,
                error_code=result.error_code or result.status.value,
                error_message=result.error_message or result.status.value,
                http_status_code=None,
            )
        now_ms = self._now_ms()
        finished_at_ms = now_ms if result.status.is_terminal() else None
        updated = await self._video_task_repository.mark_result(
            task_id=task.task_id,
            status=result.status,
            result_snapshot=result_to_snapshot(result),
            provider_response_snapshot=result.raw_response,
            raw_usage=result_raw_usage(result),
            error_code=result.error_code,
            error_message=result.error_message,
            http_status_code=None,
            finished_at_ms=finished_at_ms,
            now_ms=now_ms,
        )
        if result.status.is_terminal():
            await self._release_capacity_slot(task=task, model_provider=model.provider)
        return updated

    async def _release_capacity_slot(
        self,
        *,
        task: VideoGenerationTask,
        model_provider: str,
    ) -> None:
        if self._video_capacity_store is None or not task.provider_task_id:
            return
        try:
            await self._video_capacity_store.release_active_slot(
                provider=_provider_enum(model_provider),
                provider_model=task.provider_model_name,
                task_id=task.task_id,
            )
        except Exception:
            # DB terminal state is the source of truth. Capacity slots have
            # TTLs, so a transient Redis failure must not roll back result
            # persistence or OSS/billing work.
            return

    async def _refresh_terminal_asset_urls(
        self,
        task: VideoGenerationTask,
    ) -> VideoGenerationTask:
        """Refresh signed OSS URLs for persisted terminal result snapshots."""

        if (
            task.result_snapshot is None
            or self._video_oss_persist_service is None
            or task.status is not VideoTaskStatusEnum.SUCCEEDED
        ):
            return task
        refreshed_snapshot = await self._video_oss_persist_service.refresh_result_snapshot_urls(
            task.result_snapshot
        )
        if refreshed_snapshot == task.result_snapshot:
            return task
        return replace(task, result_snapshot=refreshed_snapshot)


def _same_owner(task: VideoGenerationTask, billing_identity: BillingIdentity) -> bool:
    return (
        task.user_uuid == billing_identity.user_uuid
        and task.company_uuid == billing_identity.company_uuid
        and task.caller_service == billing_identity.caller_service
    )


def _is_out_of_order_provider_result(
    *,
    current_status: VideoTaskStatusEnum,
    incoming_status: VideoTaskStatusEnum,
) -> bool:
    if incoming_status.is_terminal():
        return False
    return _provider_status_rank(incoming_status) < _provider_status_rank(current_status)


def _provider_status_rank(status: VideoTaskStatusEnum) -> int:
    if status is VideoTaskStatusEnum.QUEUED:
        return 0
    if status is VideoTaskStatusEnum.SUBMITTING:
        return 0
    if status is VideoTaskStatusEnum.SUBMITTED:
        return 1
    if status is VideoTaskStatusEnum.RUNNING:
        return 2
    return 3


__all__ = ["VideoProviderResultApplyOutcome", "VideoTaskApplicationService"]
