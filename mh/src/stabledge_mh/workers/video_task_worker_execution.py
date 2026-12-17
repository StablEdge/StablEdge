"""Provider-submit execution helper for :mod:`video_task_worker`."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from typing import Any

from stabledge_mh.application.services.video_generation_billing import record_failure
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.video_generation_request import (
    VideoContentPart,
    VideoGenerationRequest,
)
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
from stabledge_mh.services.video_provider_adapter_router import VideoProviderAdapterRouter
from stabledge_mh.workers import video_task_worker_shared as shared
from stabledge_mh.workers.video_task_worker_shared import (
    VideoTaskWorkerSettings,
    WorkerOutcome,
)


@dataclass(frozen=True, slots=True)
class VideoCapacityLimits:
    rpm: int
    max_active: int


@dataclass(frozen=True, slots=True)
class VideoCapacityLease:
    provider: ProviderEnum
    provider_model: str
    task_id: str


class VideoTaskWorkerExecution:
    """Encapsulate provider submit + local state transitions."""

    def __init__(
        self,
        *,
        settings: VideoTaskWorkerSettings,
        logger: logging.Logger,
        task_repository: VideoGenerationTaskRepository,
        status_store: VideoTaskStatusStore,
        cancel_store: VideoTaskCancelStore,
        model_registry: VideoModelRegistryService,
        api_key_selector: VideoApiKeySelector,
        provider_adapter_router: VideoProviderAdapterRouter,
        capacity_store: VideoTaskCapacityStore | None = None,
        video_usage_billing_repository: VideoUsageBillingRepository | None = None,
    ) -> None:
        self._settings = settings
        self._logger = logger
        self._task_repository = task_repository
        self._status_store = status_store
        self._cancel_store = cancel_store
        self._capacity_store = capacity_store
        self._model_registry = model_registry
        self._api_key_selector = api_key_selector
        self._provider_adapter_router = provider_adapter_router
        self._video_usage_billing_repository = video_usage_billing_repository

    async def safe_set_status(
        self,
        *,
        task_id: str,
        status: VideoTaskStatusEnum,
        updated_at_ms: int,
        attempt_count: int,
        error_code: str | None = None,
    ) -> None:
        """Best-effort hot-status update; DB remains source of truth."""

        try:
            await self._status_store.set_status(
                task_id=task_id,
                status=status,
                updated_at_ms=updated_at_ms,
                ttl_seconds=self._settings.hot_status_ttl_seconds,
                error_code=error_code,
                attempt_count=attempt_count,
            )
        except Exception:  # noqa: BLE001
            self._logger.warning(
                "video_task_worker hot-status-update-failed task_id=%s status=%s",
                task_id,
                status.value,
                exc_info=True,
            )

    async def safe_clear_cancel(self, *, task_id: str) -> None:
        """Best-effort cancel flag cleanup."""

        try:
            await self._cancel_store.clear(task_id=task_id)
        except Exception:  # noqa: BLE001
            self._logger.warning(
                "video_task_worker cancel-clear-failed task_id=%s",
                task_id,
                exc_info=True,
            )

    async def acquire_submit_capacity(self, *, task: VideoGenerationTask) -> "VideoCapacityLease | None":
        """Wait until the provider/model has submit capacity for this queued task."""

        if self._capacity_store is None:
            return None

        model = await self._model_registry.get_model_config(task.model_id)
        provider = _provider_enum(model.provider)
        limits = _resolve_capacity_limits(
            model=model,
            task=task,
            account_tier=self._settings.provider_account_tier,
        )
        if limits is None:
            return None

        while True:
            active_acquired = await self._capacity_store.try_acquire_active_slot(
                provider=provider,
                provider_model=model.provider_model_name,
                task_id=task.task_id,
                limit=limits.max_active,
                ttl_seconds=self._settings.active_slot_ttl_seconds,
            )
            if not active_acquired:
                self._logger.info(
                    "video_task_worker capacity-wait active-full task_id=%s provider=%s "
                    "provider_model=%s max_active=%d",
                    task.task_id,
                    provider.value,
                    model.provider_model_name,
                    limits.max_active,
                )
                await asyncio.sleep(self._settings.capacity_retry_delay_seconds)
                continue

            token = await self._capacity_store.try_acquire_submit_token(
                provider=provider,
                provider_model=model.provider_model_name,
                rpm_limit=limits.rpm,
            )
            if token.acquired:
                return VideoCapacityLease(
                    provider=provider,
                    provider_model=model.provider_model_name,
                    task_id=task.task_id,
                )

            await self.release_submit_capacity(
                VideoCapacityLease(
                    provider=provider,
                    provider_model=model.provider_model_name,
                    task_id=task.task_id,
                )
            )
            sleep_seconds = token.retry_after_seconds or self._settings.capacity_retry_delay_seconds
            self._logger.info(
                "video_task_worker capacity-wait rpm-full task_id=%s provider=%s "
                "provider_model=%s rpm=%d retry_after=%.3f",
                task.task_id,
                provider.value,
                model.provider_model_name,
                limits.rpm,
                sleep_seconds,
            )
            await asyncio.sleep(min(sleep_seconds, self._settings.capacity_retry_delay_seconds))

    async def release_submit_capacity(self, lease: "VideoCapacityLease | None") -> None:
        if lease is None or self._capacity_store is None:
            return
        try:
            await self._capacity_store.release_active_slot(
                provider=lease.provider,
                provider_model=lease.provider_model,
                task_id=lease.task_id,
            )
        except Exception:  # noqa: BLE001
            self._logger.warning(
                "video_task_worker capacity-release-failed task_id=%s provider=%s "
                "provider_model=%s",
                lease.task_id,
                lease.provider.value,
                lease.provider_model,
                exc_info=True,
            )

    async def submit_provider_task(self, *, task: VideoGenerationTask) -> WorkerOutcome:
        """Submit one local queued task to its configured video provider."""

        try:
            return await self._submit_provider_task(task=task)
        except asyncio.TimeoutError:
            return await self.finalize_failure(
                task=task,
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                message=(
                    "video task submit timed out after "
                    f"{self._settings.provider_timeout_seconds}s in the worker"
                ),
                http_status_code=504,
                provider_response_snapshot=None,
            )
        except AppBaseException as exc:
            return await self.finalize_failure(
                task=task,
                code=exc.code,
                message=exc.message or str(exc),
                http_status_code=exc.status_code,
                provider_response_snapshot=exc.upstream_error,
            )
        except Exception as exc:  # noqa: BLE001
            return await self.finalize_failure(
                task=task,
                code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                message=f"unexpected video worker error: {exc!r}",
                http_status_code=500,
                provider_response_snapshot=None,
            )

    async def _submit_provider_task(self, *, task: VideoGenerationTask) -> WorkerOutcome:
        model = await self._model_registry.get_model_config(task.model_id)
        provider = _provider_enum(model.provider)
        credentials = await self._api_key_selector.select_keys(
            provider,
            model_id=task.model_id,
            provider_model_name=task.provider_model_name,
        )
        if not credentials:
            return await self.finalize_failure(
                task=task,
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE.value,
                message="no available video provider key",
                http_status_code=None,
                provider_response_snapshot=None,
            )

        adapter = self._provider_adapter_router.route_video(provider)
        request = _request_from_task(task)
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
                upstream_task = await asyncio.wait_for(
                    adapter.create_task(
                        request=request,
                        relay_context=relay_context,
                        credential=credential,
                    ),
                    timeout=self._settings.provider_timeout_seconds,
                )
            except NonRetryableProviderException as exc:
                return await self.finalize_failure(
                    task=task,
                    code=exc.code,
                    message=exc.message or str(exc),
                    http_status_code=exc.status_code,
                    provider_response_snapshot=exc.upstream_error,
                )
            except RetryableProviderException as exc:
                last_retryable_error = exc
                continue

            if not upstream_task.provider_task_id:
                return await self.finalize_failure(
                    task=task,
                    code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE.value,
                    message="video provider did not return a task id",
                    http_status_code=None,
                    provider_response_snapshot=None,
                )

            if await self._cancel_store.is_canceled(task_id=task.task_id):
                return await self.finalize_canceled(task=task)

            now = shared.now_ms()
            updated = await self._task_repository.mark_submitted(
                task_id=task.task_id,
                provider_task_id=upstream_task.provider_task_id,
                submitted_at_ms=now,
                now_ms=now,
                provider_request_snapshot=upstream_task.request_snapshot,
            )
            await self.safe_set_status(
                task_id=updated.task_id,
                status=updated.status,
                updated_at_ms=updated.gmt_modified_ms,
                attempt_count=updated.attempt_count,
            )
            await self.safe_clear_cancel(task_id=updated.task_id)
            self._logger.info(
                "video_task_worker submitted task_id=%s trace_id=%s provider_task_id=%s",
                updated.task_id,
                updated.trace_id,
                updated.provider_task_id,
            )
            return WorkerOutcome(
                handled=True,
                status=updated.status,
                error_code=None,
                duration_ms=0,
            )

        if last_retryable_error is not None:
            return await self.finalize_failure(
                task=task,
                code=last_retryable_error.code,
                message=last_retryable_error.message or str(last_retryable_error),
                http_status_code=last_retryable_error.status_code,
                provider_response_snapshot=last_retryable_error.upstream_error,
            )

        return await self.finalize_failure(
            task=task,
            code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE.value,
            message="no available video provider key",
            http_status_code=None,
            provider_response_snapshot=None,
        )

    async def finalize_failure(
        self,
        *,
        task: VideoGenerationTask,
        code: str,
        message: str,
        http_status_code: int | None,
        provider_response_snapshot: dict[str, Any] | None,
    ) -> WorkerOutcome:
        """Persist a failed terminal state."""

        now = shared.now_ms()
        updated = await self._task_repository.mark_failed(
            task_id=task.task_id,
            error_code=code,
            error_message=message,
            http_status_code=http_status_code,
            provider_response_snapshot=provider_response_snapshot,
            finished_at_ms=now,
            now_ms=now,
        )
        await self.safe_set_status(
            task_id=updated.task_id,
            status=updated.status,
            updated_at_ms=updated.gmt_modified_ms,
            attempt_count=updated.attempt_count,
            error_code=updated.error_code,
        )
        await self._safe_record_terminal_audit(
            task=updated,
            error_code=code,
            error_message=message,
            http_status_code=http_status_code,
        )
        await self.safe_clear_cancel(task_id=updated.task_id)
        self._logger.warning(
            "video_task_worker failure task_id=%s trace_id=%s code=%s",
            updated.task_id,
            updated.trace_id,
            code,
        )
        return WorkerOutcome(
            handled=True,
            status=updated.status,
            error_code=code,
            duration_ms=0,
        )

    async def finalize_canceled(self, *, task: VideoGenerationTask) -> WorkerOutcome:
        """Persist a canceled terminal state."""

        now = shared.now_ms()
        updated = await self._task_repository.mark_canceled(
            task_id=task.task_id,
            finished_at_ms=now,
            now_ms=now,
        )
        await self.safe_set_status(
            task_id=updated.task_id,
            status=updated.status,
            updated_at_ms=updated.gmt_modified_ms,
            attempt_count=updated.attempt_count,
        )
        await self._safe_record_terminal_audit(
            task=updated,
            error_code=VideoTaskStatusEnum.CANCELED.value,
            error_message=VideoTaskStatusEnum.CANCELED.value,
            http_status_code=None,
        )
        await self.safe_clear_cancel(task_id=updated.task_id)
        self._logger.info(
            "video_task_worker cancel-observed task_id=%s trace_id=%s",
            updated.task_id,
            updated.trace_id,
        )
        return WorkerOutcome(
            handled=True,
            status=updated.status,
            error_code=None,
            duration_ms=0,
        )

    async def _safe_record_terminal_audit(
        self,
        *,
        task: VideoGenerationTask,
        error_code: str,
        error_message: str,
        http_status_code: int | None,
    ) -> None:
        try:
            model = await self._model_registry.get_model_config(task.model_id)
            await record_failure(
                repository=self._video_usage_billing_repository,
                task=task,
                model=model,
                error_code=error_code,
                error_message=error_message,
                http_status_code=http_status_code,
            )
        except Exception as exc:  # noqa: BLE001
            self._logger.warning(
                "video_task_worker terminal-audit-failed task_id=%s trace_id=%s "
                "error_code=%s exception_type=%s",
                task.task_id,
                task.trace_id,
                error_code,
                type(exc).__name__,
                exc_info=True,
            )


def _provider_enum(provider: str) -> ProviderEnum:
    try:
        return ProviderEnum(provider)
    except ValueError as exc:
        raise AppBaseException(
            code=ErrorCodeEnum.VALIDATION_ERROR.value,
            message=f"unsupported video provider: {provider}",
            status_code=400,
        ) from exc


def _request_from_task(task: VideoGenerationTask) -> VideoGenerationRequest:
    snapshot = dict(task.request_snapshot or {})
    return VideoGenerationRequest(
        trace_id=task.trace_id,
        request_id=task.request_id,
        model_id=str(snapshot.get("model") or task.model_id),
        content=[_content_part(part) for part in snapshot.get("content", [])],
        ratio=str(snapshot.get("ratio") or "adaptive"),
        duration=int(snapshot.get("duration") or 5),
        resolution=str(snapshot.get("resolution") or "720p"),
        generate_audio=bool(snapshot.get("generate_audio", False)),
        watermark=bool(snapshot.get("watermark", False)),
        return_last_frame=bool(snapshot.get("return_last_frame", False)),
        priority=snapshot.get("priority"),
        safety_identifier=snapshot.get("safety_identifier"),
        extra=dict(snapshot.get("extra") or {}),
        user=snapshot.get("user"),
    )


def _resolve_capacity_limits(
    *,
    model: Any,
    task: VideoGenerationTask,
    account_tier: str,
) -> VideoCapacityLimits | None:
    constraints = dict(model.constraints or {})
    online = dict((constraints.get("rate_limits") or {}).get("online_inference") or {})
    if not online:
        return None

    selected = online
    resolution = str((task.request_snapshot or {}).get("resolution") or "").lower()
    by_resolution = online.get("by_resolution") or {}
    if resolution and isinstance(by_resolution, dict) and resolution in by_resolution:
        selected = dict(by_resolution[resolution] or {})
    elif "default" in online:
        selected = dict(online.get("default") or {})

    rpm = _tier_value(selected.get("rpm") or online.get("rpm"), account_tier)
    max_active = _tier_value(
        selected.get("max_concurrent") or online.get("max_concurrent"),
        account_tier,
    )
    if rpm is None or max_active is None:
        return None
    return VideoCapacityLimits(rpm=rpm, max_active=max_active)


def _tier_value(raw: Any, account_tier: str) -> int | None:
    if raw is None:
        return None
    if isinstance(raw, int):
        return raw
    if isinstance(raw, dict):
        value = raw.get(account_tier)
        if value is None:
            value = raw.get("enterprise") or raw.get("default")
        return int(value) if value is not None else None
    return int(raw)


def _content_part(raw: Any) -> VideoContentPart:
    part = dict(raw or {})
    return VideoContentPart(
        type=part["type"],
        text=part.get("text"),
        url=part.get("url"),
        role=part.get("role"),
    )


__all__ = ["VideoCapacityLease", "VideoCapacityLimits", "VideoTaskWorkerExecution"]
