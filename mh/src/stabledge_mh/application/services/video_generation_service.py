"""Application service for submitting asynchronous video generation tasks."""

from __future__ import annotations

import time
import uuid
from typing import Callable

from fastapi import status

from stabledge_mh.application.commands.video_generation_create_command import (
    VideoGenerationCreateCommand,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.retryable import (
    NonRetryableProviderException,
    RetryableProviderException,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.video_generation_request import (
    VideoContentPart,
    VideoGenerationRequest,
)
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.infra.job_queue import (
    VideoTaskCancelStore,
    VideoTaskIdempotencyStore,
    VideoTaskQueue,
    VideoTaskStatusStore,
)
from stabledge_mh.repo.video_generation_task_repository import VideoGenerationTaskRepository
from stabledge_mh.services.video_api_key_selector import VideoApiKeySelector
from stabledge_mh.services.video_model_registry_service import VideoModelRegistryService
from stabledge_mh.services.video_provider_adapter_router import VideoProviderAdapterRouter


def _default_now_ms() -> int:
    return int(time.time() * 1000)


def _default_task_id() -> str:
    return f"video_task_{uuid.uuid4().hex}"


class VideoGenerationApplicationService:
    """Submit video generation tasks through the provider adapter boundary."""

    def __init__(
        self,
        *,
        video_model_registry_service: VideoModelRegistryService,
        video_api_key_selector: VideoApiKeySelector,
        video_provider_adapter_router: VideoProviderAdapterRouter,
        video_task_repository: VideoGenerationTaskRepository,
        video_task_queue: VideoTaskQueue | None = None,
        video_status_store: VideoTaskStatusStore | None = None,
        video_cancel_store: VideoTaskCancelStore | None = None,
        video_idempotency_store: VideoTaskIdempotencyStore | None = None,
        hot_status_ttl_seconds: int = 86_400,
        cancel_ttl_seconds: int = 86_400,
        idempotency_ttl_seconds: int = 86_400,
        default_max_attempts: int = 1,
        now_ms: Callable[[], int] = _default_now_ms,
        task_id_factory: Callable[[], str] = _default_task_id,
    ) -> None:
        self._video_model_registry_service = video_model_registry_service
        self._video_api_key_selector = video_api_key_selector
        self._video_provider_adapter_router = video_provider_adapter_router
        self._video_task_repository = video_task_repository
        self._video_task_queue = video_task_queue
        self._video_status_store = video_status_store
        self._video_cancel_store = video_cancel_store
        self._video_idempotency_store = video_idempotency_store
        self._hot_status_ttl_seconds = hot_status_ttl_seconds
        self._cancel_ttl_seconds = cancel_ttl_seconds
        self._idempotency_ttl_seconds = idempotency_ttl_seconds
        self._default_max_attempts = max(1, int(default_max_attempts))
        self._now_ms = now_ms
        self._task_id_factory = task_id_factory

    async def submit(self, command: VideoGenerationCreateCommand) -> VideoGenerationTask:
        model = await self._video_model_registry_service.get_model_config(command.model_id)
        provider = _provider_enum(model.provider)
        if self._video_task_queue is not None:
            return await self._submit_queued(command=command, model=model, provider=provider)

        credentials = await self._video_api_key_selector.select_keys(
            provider,
            model_id=command.model_id,
            provider_model_name=model.provider_model_name,
        )
        if not credentials:
            raise ProviderException(
                message="no available video provider key",
                code=ErrorCodeEnum.PROVIDER_KEY_UNAVAILABLE,
            )
        adapter = self._video_provider_adapter_router.route_video(provider)
        domain_request = _request_from_command(command)
        relay_context = RelayContext(
            trace_id=command.trace_id,
            request_id=command.request_id,
            model_id=command.model_id,
            provider=provider,
            provider_model=model.provider_model_name,
            timeout_seconds=model.timeout_seconds,
        )
        return await self._submit_direct(
            command=command,
            model=model,
            provider=provider,
            adapter=adapter,
            credentials=credentials,
            domain_request=domain_request,
            relay_context=relay_context,
        )

    async def _submit_queued(
        self,
        *,
        command: VideoGenerationCreateCommand,
        model,
        provider: ProviderEnum,
    ) -> VideoGenerationTask:
        if command.idempotency_key and self._video_idempotency_store is not None:
            cached_task_id = await self._video_idempotency_store.get_task_id(
                caller_service=command.billing_identity.caller_service,
                idempotency_key=command.idempotency_key,
            )
            if cached_task_id is not None:
                existing = await self._video_task_repository.get_by_task_id(cached_task_id)
                if existing is not None:
                    return existing
            existing = await self._video_task_repository.find_by_idempotency(
                caller_service=command.billing_identity.caller_service,
                idempotency_key=command.idempotency_key,
            )
            if existing is not None:
                await self._remember_idempotency_safely(existing)
                return existing

        now_ms = self._now_ms()
        task = VideoGenerationTask(
            task_id=self._task_id_factory(),
            trace_id=command.trace_id,
            request_id=command.request_id,
            status=VideoTaskStatusEnum.QUEUED,
            model_id=command.model_id,
            provider=provider.value,
            provider_model_name=model.provider_model_name,
            request_snapshot=_request_snapshot(command),
            user_uuid=command.billing_identity.user_uuid,
            company_uuid=command.billing_identity.company_uuid,
            caller_service=command.billing_identity.caller_service,
            idempotency_key=command.idempotency_key,
            queued_at_ms=now_ms,
            gmt_create_ms=now_ms,
            gmt_modified_ms=now_ms,
            max_attempts=self._default_max_attempts,
        )
        try:
            stored = await self._video_task_repository.create(task)
        except Exception as exc:
            existing = await self._find_existing_idempotent_task(command)
            if existing is not None:
                await self._remember_idempotency_safely(existing)
                return existing
            raise AppBaseException(
                code=ErrorCodeEnum.VIDEO_TASK_PERSIST_FAILED.value,
                message="video task persistence failed",
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            ) from exc
        try:
            await self._video_task_queue.publish(
                task_id=stored.task_id,
                trace_id=stored.trace_id,
                request_id=stored.request_id,
                enqueued_at_ms=stored.queued_at_ms,
            )
        except Exception as exc:
            failed_at_ms = self._now_ms()
            failed = await self._video_task_repository.mark_failed(
                task_id=stored.task_id,
                error_code=ErrorCodeEnum.VIDEO_TASK_QUEUE_UNAVAILABLE.value,
                error_message="video task queue is unavailable",
                http_status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                provider_response_snapshot=None,
                finished_at_ms=failed_at_ms,
                now_ms=failed_at_ms,
            )
            if self._video_status_store is not None:
                await self._video_status_store.set_status(
                    task_id=failed.task_id,
                    status=failed.status,
                    updated_at_ms=failed.gmt_modified_ms,
                    ttl_seconds=self._hot_status_ttl_seconds,
                    attempt_count=failed.attempt_count,
                    error_code=failed.error_code,
                )
            raise AppBaseException(
                code=ErrorCodeEnum.VIDEO_TASK_QUEUE_UNAVAILABLE.value,
                message="video task queue is unavailable",
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            ) from exc
        if self._video_status_store is not None:
            try:
                await self._video_status_store.set_status(
                    task_id=stored.task_id,
                    status=stored.status,
                    updated_at_ms=stored.gmt_modified_ms,
                    ttl_seconds=self._hot_status_ttl_seconds,
                    attempt_count=stored.attempt_count,
                )
            except Exception:
                pass
        if stored.idempotency_key and self._video_idempotency_store is not None:
            await self._remember_idempotency_safely(stored)
        return stored

    async def _find_existing_idempotent_task(
        self,
        command: VideoGenerationCreateCommand,
    ) -> VideoGenerationTask | None:
        if not command.idempotency_key:
            return None
        try:
            return await self._video_task_repository.find_by_idempotency(
                caller_service=command.billing_identity.caller_service,
                idempotency_key=command.idempotency_key,
            )
        except Exception:
            return None

    async def _remember_idempotency_safely(self, task: VideoGenerationTask) -> None:
        if not task.idempotency_key or self._video_idempotency_store is None:
            return
        try:
            await self._video_idempotency_store.remember(
                caller_service=task.caller_service,
                idempotency_key=task.idempotency_key,
                task_id=task.task_id,
                ttl_seconds=self._idempotency_ttl_seconds,
            )
        except Exception:
            pass

    async def _submit_direct(
        self,
        *,
        command: VideoGenerationCreateCommand,
        model,
        provider: ProviderEnum,
        adapter,
        credentials,
        domain_request: VideoGenerationRequest,
        relay_context: RelayContext,
    ) -> VideoGenerationTask:
        now_ms = self._now_ms()
        task = VideoGenerationTask(
            task_id=self._task_id_factory(),
            trace_id=command.trace_id,
            request_id=command.request_id,
            status=VideoTaskStatusEnum.QUEUED,
            model_id=command.model_id,
            provider=provider.value,
            provider_model_name=model.provider_model_name,
            request_snapshot=_request_snapshot(command),
            user_uuid=command.billing_identity.user_uuid,
            company_uuid=command.billing_identity.company_uuid,
            caller_service=command.billing_identity.caller_service,
            idempotency_key=command.idempotency_key,
            queued_at_ms=now_ms,
            gmt_create_ms=now_ms,
            gmt_modified_ms=now_ms,
        )
        task = await self._video_task_repository.create(task)

        last_retryable_error: RetryableProviderException | None = None
        for credential in credentials:
            try:
                upstream_task = await adapter.create_task(
                    request=domain_request,
                    relay_context=relay_context,
                    credential=credential,
                )
                if not upstream_task.provider_task_id:
                    raise ProviderException(
                        message="video provider did not return a task id",
                        code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
                    )
                submitted_at_ms = self._now_ms()
                return await self._video_task_repository.mark_submitted(
                    task_id=task.task_id,
                    provider_task_id=upstream_task.provider_task_id,
                    submitted_at_ms=submitted_at_ms,
                    now_ms=submitted_at_ms,
                )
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


def _provider_enum(provider: str) -> ProviderEnum:
    try:
        return ProviderEnum(provider)
    except ValueError as exc:
        raise ValidationException(
            f"unsupported video provider: {provider}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=status.HTTP_400_BAD_REQUEST,
        ) from exc


def _request_from_command(command: VideoGenerationCreateCommand) -> VideoGenerationRequest:
    return VideoGenerationRequest(
        trace_id=command.trace_id,
        request_id=command.request_id,
        model_id=command.model_id,
        content=[_content_part(part) for part in command.content],
        ratio=command.ratio,
        duration=command.duration,
        resolution=command.resolution,
        generate_audio=command.generate_audio,
        watermark=command.watermark,
        return_last_frame=command.return_last_frame,
        priority=command.priority,
        safety_identifier=command.safety_identifier,
        extra=dict(command.extra),
        user=command.user,
    )


def _content_part(raw: dict) -> VideoContentPart:
    return VideoContentPart(
        type=raw["type"],
        text=raw.get("text"),
        url=raw.get("url"),
        role=raw.get("role"),
    )


def _request_snapshot(command: VideoGenerationCreateCommand) -> dict:
    return {
        "model": command.model_id,
        "content": [dict(part) for part in command.content],
        "ratio": command.ratio,
        "duration": command.duration,
        "resolution": command.resolution,
        "generate_audio": command.generate_audio,
        "watermark": command.watermark,
        "return_last_frame": command.return_last_frame,
        "priority": command.priority,
        "safety_identifier": command.safety_identifier,
        "extra": dict(command.extra),
        "user": command.user,
    }


__all__ = ["VideoGenerationApplicationService"]
