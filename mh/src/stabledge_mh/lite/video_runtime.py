"""Video generation components of the Me core, built once per app (§11.4).

The task surface is the server's: :class:`VideoGenerationApplicationService`
(queued submit), :class:`VideoTaskWorker` + :class:`VideoTaskWorkerExecution`
(upstream submit), :class:`VideoTaskPollWorker` + :class:`VideoTaskApplicationService`
(polling, result, cancel). Both workers run inside
:class:`~app.lite.video_worker.LiteVideoWorker`. Local collaborators:

* models and keys from ``config.yaml`` (:mod:`app.lite.media_models`); a key's
  credential carries the entry's declared fields (project id, region), so the
  adapter is built for each credential (:data:`VIDEO_ADAPTER_BUILDERS`) instead
  of once from process settings;
* local reference images are inlined right before the upstream submit, so task
  rows keep ``/v1/files/{id}/content``;
* SQLite tasks, the in-memory queue, lock and stores; no submit-rate pacing
  beyond the model's ``max_concurrency``;
* results stored as local files (:class:`LiteVideoPersistService`); a result
  that cannot be stored (too large, download keeps failing) fails the task
  instead of being fetched again on every poll;
* one usage row per finished task (``succeeded`` / ``failed`` / ``expired``),
  written by the task repository's finished hook.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from typing import Any

from fastapi import status as http_status

from stabledge_mh.application.commands.video_generation_create_command import (
    VideoGenerationCreateCommand,
)
from stabledge_mh.application.services.video_generation_service import VideoGenerationApplicationService
from stabledge_mh.application.services.video_task_application_service import VideoTaskApplicationService
from stabledge_mh.config.constants import VIDEO_GENERATION_LOGGER
from stabledge_mh.config.settings import get_settings
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.models.provider_credential import ProviderCredential
from stabledge_mh.domain.models.relay_context import RelayContext
from stabledge_mh.domain.models.video_generation_request import VideoGenerationRequest
from stabledge_mh.domain.models.video_generation_result import VideoGenerationResult
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.infra.job_queue.in_memory_video_task_infra import (
    InMemoryVideoTaskCancelStore,
    InMemoryVideoTaskIdempotencyStore,
    InMemoryVideoTaskLock,
    InMemoryVideoTaskStatusStore,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.lite.constants import (
    MEDIA_QUEUE_MAX_UNFINISHED,
    MODALITY_VIDEO,
    MODEL_CAPABILITY_UNSUPPORTED,
    QUANTITY_UNIT_SECOND,
    RESULT_FILE_DOWNLOAD_FAILED,
    RESULT_FILE_TOO_LARGE,
    USAGE_OUTCOME_ERROR,
    USAGE_OUTCOME_SUCCESS,
    VIDEO_QUEUE_FULL,
)
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.media_files import ReferenceInliner, ResultFileWriter, local_file_id
from stabledge_mh.lite.media_models import LiteMediaKeySelector, LiteVideoModelRegistry
from stabledge_mh.lite.media_persist import LiteVideoPersistService
from stabledge_mh.lite.media_types import MEDIA_TIMEOUT_RANGE
from stabledge_mh.lite.registry import LiteCredentialResolver
from stabledge_mh.lite.runtime import LiteRuntime
from stabledge_mh.lite.task_queues import LiteVideoTaskQueue
from stabledge_mh.lite.usage_store import UsageRow, UsageStore
from stabledge_mh.lite.video_tasks import LiteVideoTaskRepository
from stabledge_mh.lite.video_worker import DEFAULT_VIDEO_POLL_INTERVAL_SECONDS, LiteVideoWorker
from stabledge_mh.providers.video.base import BaseVideoGenerationAdapter
from stabledge_mh.providers.video.kling.client_factory import KlingVideoClientFactory
from stabledge_mh.providers.video.kling.video_generation_adapter import KlingVideoGenerationAdapter
from stabledge_mh.providers.video.seedance.client_factory import SeedanceVideoClientFactory
from stabledge_mh.providers.video.seedance.video_generation_adapter import SeedanceVideoGenerationAdapter
from stabledge_mh.providers.video.veo3.client_factory import Veo3VideoClientFactory
from stabledge_mh.providers.video.veo3.video_generation_adapter import Veo3VideoGenerationAdapter
from stabledge_mh.services.video_provider_adapter_router import VideoProviderAdapterRouter
from stabledge_mh.workers.video_task_poll_worker import VideoTaskPollWorker
from stabledge_mh.workers.video_task_worker import VideoTaskWorker
from stabledge_mh.workers.video_task_worker_execution import VideoTaskWorkerExecution
from stabledge_mh.workers.video_task_worker_shared import VideoTaskWorkerSettings

logger = get_logger(VIDEO_GENERATION_LOGGER)

_DAY_MS = 86_400_000
_WORKER_TIMEOUT_MARGIN_SECONDS = 60
_MAX_ATTEMPTS = 1
_POLL_BATCH = 20
_SUBMIT_BLOCK_MS = 1000
# A result download that fails this many polls in a row fails the task.
_RESULT_DOWNLOAD_ATTEMPTS = 3
_IMAGE_PART = "image_url"
# The one capability of the video catalogue rows (``capabilities`` in the model YAML).
VIDEO_GENERATION_CAPABILITY = "video_generation"
# Upstreams fetch these themselves; a local file has no address they can reach.
_URL_ONLY_PARTS = frozenset({"video_url", "audio_url"})
_DEFAULT_VERTEX_LOCATION = "us-central1"
_FIELD_PROJECT_ID = "project_id"
_FIELD_LOCATION = "location"


# ----- adapters -----

AdapterBuilder = Callable[[ProviderCredential], BaseVideoGenerationAdapter]


def _seedance(_: ProviderCredential) -> BaseVideoGenerationAdapter:
    return SeedanceVideoGenerationAdapter(client_factory=SeedanceVideoClientFactory())


def _kling(credential: ProviderCredential) -> BaseVideoGenerationAdapter:
    return KlingVideoGenerationAdapter(
        client_factory=KlingVideoClientFactory(), base_url=credential.base_url
    )


def _veo(credential: ProviderCredential) -> BaseVideoGenerationAdapter:
    extra = credential.extra_config or {}
    return Veo3VideoGenerationAdapter(
        client_factory=Veo3VideoClientFactory(),
        project_id=str(extra.get(_FIELD_PROJECT_ID) or ""),
        location=str(extra.get(_FIELD_LOCATION) or _DEFAULT_VERTEX_LOCATION),
        api_key=credential.api_key,
        gcs_manager=None,
    )


# Adapter construction per video adapter key: the server builds these once
# from process settings; here every credential brings its own address,
# project and region (``credential.base_url`` / ``extra_config``).
VIDEO_ADAPTER_BUILDERS: dict[ProviderEnum, AdapterBuilder] = {
    ProviderEnum.SEEDANCE: _seedance,
    ProviderEnum.KLING: _kling,
    ProviderEnum.VEO3: _veo,
}


def _as_task_error(exc: LiteHttpError) -> AppBaseException:
    return AppBaseException(code=exc.error_code, message=exc.message, status_code=exc.status_code)


class CredentialBoundVideoAdapter:
    """A server adapter built for each call from the credential it is called with.

    Local reference images are inlined before the upstream submit; a missing
    or invalid file fails the task with its reference error code.
    """

    def __init__(self, build: AdapterBuilder, inliner: ReferenceInliner) -> None:
        self._build = build
        self._inliner = inliner

    async def _inline(self, request: VideoGenerationRequest) -> VideoGenerationRequest:
        positions = [
            index
            for index, part in enumerate(request.content)
            if part.type == _IMAGE_PART and part.url and local_file_id(part.url) is not None
        ]
        if not positions:
            return request
        try:
            urls = await self._inliner.inline_images(
                [str(request.content[index].url) for index in positions]
            )
        except LiteHttpError as exc:
            raise _as_task_error(exc) from exc
        content = list(request.content)
        for index, url in zip(positions, urls, strict=True):
            content[index] = replace(content[index], url=url)
        return replace(request, content=content)

    async def create_task(
        self,
        *,
        request: VideoGenerationRequest,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> VideoGenerationTask:
        request = await self._inline(request)
        return await self._build(credential).create_task(
            request=request, relay_context=relay_context, credential=credential
        )

    async def get_task(
        self,
        *,
        provider_task_id: str,
        relay_context: RelayContext,
        credential: ProviderCredential,
    ) -> VideoGenerationResult:
        return await self._build(credential).get_task(
            provider_task_id=provider_task_id, relay_context=relay_context, credential=credential
        )


def build_video_adapters(inliner: ReferenceInliner) -> VideoProviderAdapterRouter:
    return VideoProviderAdapterRouter(
        {
            provider: CredentialBoundVideoAdapter(build, inliner)  # type: ignore[misc]
            for provider, build in VIDEO_ADAPTER_BUILDERS.items()
        }
    )


# ----- usage -----


def _requested_seconds(task: VideoGenerationTask) -> str | None:
    value = (task.request_snapshot or {}).get("duration")
    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return str(value)
    return None


class LiteVideoUsage:
    """Writes the usage row of a finished video task (the repository's finished hook)."""

    def __init__(
        self, store: UsageStore, config_store: ConfigStore, tasks: LiteVideoTaskRepository
    ) -> None:
        self._store = store
        self._config_store = config_store
        self._tasks = tasks

    async def record(self, task: VideoGenerationTask) -> None:
        config = self._config_store.current
        if not config.server.usage_log:
            return
        succeeded = task.status is VideoTaskStatusEnum.SUCCEEDED
        context = await self._tasks.usage_context(task.task_id)
        model = config.model(task.model_id)
        start = task.started_at_ms or task.queued_at_ms
        duration = task.finished_at_ms - start if task.finished_at_ms and start else None
        quantity = _requested_seconds(task) if succeeded else None
        try:
            await self._store.insert(
                UsageRow(
                    modality=MODALITY_VIDEO,
                    endpoint="video_generation",
                    model_id=task.model_id,
                    outcome=USAGE_OUTCOME_SUCCESS if succeeded else USAGE_OUTCOME_ERROR,
                    request_id=task.request_id,
                    trace_id=task.trace_id,
                    provider_id=model.provider if model is not None else None,
                    conversation_id=context.conversation_id,
                    purpose=context.purpose,
                    error_code=None if succeeded else (task.error_code or task.status.value),
                    quantity=quantity,
                    quantity_unit=QUANTITY_UNIT_SECOND if quantity is not None else None,
                    duration_ms=duration,
                )
            )
        except Exception:  # noqa: BLE001 - a lost usage row never fails the task
            logger.exception("video usage_record insert failed task_id=%s", task.task_id)


# ----- services -----


def _parts(content: Sequence[dict[str, Any]], types: frozenset[str]) -> list[str]:
    return [
        str(part["url"])
        for part in content
        if isinstance(part, dict) and part.get("type") in types and isinstance(part.get("url"), str)
    ]


class LiteVideoGenerationService(VideoGenerationApplicationService):
    """The server submit service plus the Me submit checks (idempotent replays skip them)."""

    def __init__(
        self,
        *,
        registry: LiteVideoModelRegistry,
        tasks: LiteVideoTaskRepository,
        inliner: ReferenceInliner,
        queue_limit: int = MEDIA_QUEUE_MAX_UNFINISHED,
        **kwargs: Any,
    ) -> None:
        super().__init__(
            video_model_registry_service=registry, video_task_repository=tasks, **kwargs
        )
        self._lite_registry = registry
        self._tasks = tasks
        self._inliner = inliner
        self._queue_limit = queue_limit

    async def submit(self, command: VideoGenerationCreateCommand) -> VideoGenerationTask:
        if command.idempotency_key and await self._tasks.find_by_idempotency(
            caller_service=command.billing_identity.caller_service,
            idempotency_key=command.idempotency_key,
        ):
            return await super().submit(command)  # replays the original task
        binding = self._lite_registry.binding(command.model_id)
        if binding is None:
            return await super().submit(command)  # the server's MODEL_NOT_FOUND
        supported = list(binding.row.capabilities)
        if VIDEO_GENERATION_CAPABILITY not in supported:
            raise LiteHttpError(
                http_status.HTTP_400_BAD_REQUEST,
                MODEL_CAPABILITY_UNSUPPORTED,
                f"video model '{command.model_id}' does not support"
                f" '{VIDEO_GENERATION_CAPABILITY}'",
                details={
                    "model_id": command.model_id,
                    "capability": VIDEO_GENERATION_CAPABILITY,
                    "supported": supported,
                },
            )
        self._inliner.reject_local_videos(_parts(command.content, _URL_ONLY_PARTS))
        await self._inliner.check_images(_parts(command.content, frozenset({_IMAGE_PART})))
        if await self._tasks.count_unfinished() >= self._queue_limit:
            raise AppBaseException(
                code=VIDEO_QUEUE_FULL,
                message="too many unfinished video tasks; retry shortly",
                status_code=http_status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return await super().submit(command)


class LiteVideoTaskService(VideoTaskApplicationService):
    """The server task service; a result that cannot be stored fails the task.

    The server wraps every persist error as ``VIDEO_OSS_PERSIST_FAILED`` and
    leaves the task open, so the next poll downloads again. Here a result over
    the size limit fails at once, a download failure after
    :data:`_RESULT_DOWNLOAD_ATTEMPTS` polls; the task keeps the result error code.
    A polled task whose model was removed from ``config.yaml`` fails with
    ``MODEL_NOT_FOUND`` (the upstream job is no longer tracked).
    """

    def __init__(
        self,
        *,
        registry: LiteVideoModelRegistry,
        tasks: LiteVideoTaskRepository,
        cancel_store: InMemoryVideoTaskCancelStore,
        **kwargs: Any,
    ) -> None:
        super().__init__(
            video_model_registry_service=registry,
            video_task_repository=tasks,
            video_cancel_store=cancel_store,
            **kwargs,
        )
        self._lite_registry = registry
        self._tasks = tasks
        self._cancel_store = cancel_store
        self._download_failures: dict[str, int] = {}

    async def refresh_task(self, task: VideoGenerationTask) -> VideoGenerationTask:
        """A task whose model left ``config.yaml`` fails instead of erroring on every poll."""
        if (
            not task.status.is_terminal()
            and self._lite_registry.binding(task.model_id) is None
            and not await self._cancel_store.is_canceled(task_id=task.task_id)
        ):
            failed = await self._tasks.force_fail(
                task_id=task.task_id,
                error_code=ErrorCodeEnum.MODEL_NOT_FOUND.value,
                error_message=f"video model '{task.model_id}' is no longer configured",
                now_ms=int(time.time() * 1000),
            )
            return failed if failed is not None else task
        return await super().refresh_task(task)

    def _gives_up(self, task_id: str, code: str) -> bool:
        if code == RESULT_FILE_TOO_LARGE:
            return True
        if code != RESULT_FILE_DOWNLOAD_FAILED:
            return False
        count = self._download_failures.get(task_id, 0) + 1
        self._download_failures[task_id] = count
        return count >= _RESULT_DOWNLOAD_ATTEMPTS

    async def _apply_provider_result(
        self, *, task: VideoGenerationTask, result: VideoGenerationResult
    ) -> VideoGenerationTask:
        try:
            updated = await super()._apply_provider_result(task=task, result=result)
        except AppBaseException as exc:
            cause = exc.__cause__
            if not isinstance(cause, AppBaseException) or not self._gives_up(
                task.task_id, cause.code
            ):
                raise
            self._download_failures.pop(task.task_id, None)
            failed = await self._tasks.force_fail(
                task_id=task.task_id,
                error_code=cause.code,
                error_message=cause.message,
                now_ms=int(time.time() * 1000),
            )
            return failed if failed is not None else task
        self._download_failures.pop(task.task_id, None)
        return updated


# ----- assembly -----


@dataclass(eq=False)
class LiteVideo:
    """Everything the video routes and the lifespan need."""

    registry: LiteVideoModelRegistry
    tasks: LiteVideoTaskRepository
    submit_service: LiteVideoGenerationService
    task_service: LiteVideoTaskService
    worker: LiteVideoWorker

    async def start(self) -> int:
        return await self.worker.start()

    async def stop(self) -> None:
        await self.worker.stop()

    async def purge_finished(self, retention_days: int) -> int:
        cutoff = int(time.time() * 1000) - retention_days * _DAY_MS
        return await self.tasks.purge_finished_before(cutoff)


def _worker_settings() -> VideoTaskWorkerSettings:
    settings = get_settings()
    # Outer submit budget above the longest model timeout; the lock outlives
    # the budget and a pending entry is reclaimed only after the lock expired.
    timeout = MEDIA_TIMEOUT_RANGE[1] + _WORKER_TIMEOUT_MARGIN_SECONDS
    lock_ttl = timeout + _WORKER_TIMEOUT_MARGIN_SECONDS
    return VideoTaskWorkerSettings(
        worker_concurrency=1,  # LiteVideoWorker paces by model instead
        provider_timeout_seconds=timeout,
        lock_ttl_seconds=lock_ttl,
        hot_status_ttl_seconds=settings.video_task_hot_status_ttl_seconds,
        poll_block_ms=_SUBMIT_BLOCK_MS,
        reclaim_min_idle_ms=(lock_ttl + 1) * 1000,
    )


def _concurrency_for(registry: LiteVideoModelRegistry) -> Callable[[str], int]:
    def limit(model_id: str) -> int:
        binding = registry.binding(model_id)
        return binding.concurrency if binding is not None else 1

    return limit


def build_lite_video(runtime: LiteRuntime, resolver: LiteCredentialResolver) -> LiteVideo:
    """Construct every component; no I/O."""
    settings = get_settings()
    worker_settings = _worker_settings()
    store = runtime.config_store
    registry = LiteVideoModelRegistry(store)
    tasks = LiteVideoTaskRepository(runtime.db)
    usage = LiteVideoUsage(runtime.usage_store, store, tasks)
    tasks.set_on_finished(usage.record)
    inliner = ReferenceInliner(runtime.file_repository, runtime.file_storage)
    selector = LiteMediaKeySelector(store, resolver, MODALITY_VIDEO)
    router = build_video_adapters(inliner)
    persist = LiteVideoPersistService(
        ResultFileWriter(runtime.file_repository, runtime.file_storage)
    )
    queue = LiteVideoTaskQueue()
    status_store = InMemoryVideoTaskStatusStore()
    cancel_store = InMemoryVideoTaskCancelStore()

    def task_service(refresh_on_get: bool) -> LiteVideoTaskService:
        return LiteVideoTaskService(
            registry=registry,
            tasks=tasks,
            cancel_store=cancel_store,
            video_api_key_selector=selector,
            video_provider_adapter_router=router,
            video_usage_billing_repository=None,  # rows come from the finished hook
            video_oss_persist_service=persist,
            video_capacity_store=None,
            video_status_store=status_store,
            refresh_unfinished_on_get=refresh_on_get,
            hot_status_ttl_seconds=settings.video_task_hot_status_ttl_seconds,
            cancel_ttl_seconds=settings.video_task_cancel_ttl_seconds,
        )

    submit_service = LiteVideoGenerationService(
        registry=registry,
        tasks=tasks,
        inliner=inliner,
        video_api_key_selector=selector,
        video_provider_adapter_router=router,
        video_task_queue=queue,
        video_status_store=status_store,
        video_cancel_store=cancel_store,
        video_idempotency_store=InMemoryVideoTaskIdempotencyStore(),
        hot_status_ttl_seconds=settings.video_task_hot_status_ttl_seconds,
        cancel_ttl_seconds=settings.video_task_cancel_ttl_seconds,
        idempotency_ttl_seconds=settings.video_task_idempotency_ttl_seconds,
        default_max_attempts=_MAX_ATTEMPTS,
    )
    execution = VideoTaskWorkerExecution(
        settings=worker_settings,
        logger=logger,
        task_repository=tasks,
        status_store=status_store,
        cancel_store=cancel_store,
        model_registry=registry,
        api_key_selector=selector,
        provider_adapter_router=router,
        capacity_store=None,
        video_usage_billing_repository=None,
    )
    submitter = VideoTaskWorker(
        task_repository=tasks,
        task_queue=queue,
        status_store=status_store,
        cancel_store=cancel_store,
        task_lock=InMemoryVideoTaskLock(),
        execution=execution,
        settings=worker_settings,
    )
    poller = VideoTaskPollWorker(
        task_repository=tasks,
        task_service=task_service(refresh_on_get=True),
        poll_interval_seconds=int(DEFAULT_VIDEO_POLL_INTERVAL_SECONDS),
        batch_size=_POLL_BATCH,
    )
    worker = LiteVideoWorker(
        submitter=submitter,
        poller=poller,
        queue=queue,
        repository=tasks,
        concurrency_for=_concurrency_for(registry),
    )
    return LiteVideo(
        registry=registry,
        tasks=tasks,
        submit_service=submit_service,
        task_service=task_service(refresh_on_get=False),
        worker=worker,
    )


__all__ = [
    "VIDEO_ADAPTER_BUILDERS",
    "VIDEO_GENERATION_CAPABILITY",
    "CredentialBoundVideoAdapter",
    "LiteVideo",
    "LiteVideoGenerationService",
    "LiteVideoTaskService",
    "LiteVideoUsage",
    "build_lite_video",
    "build_video_adapters",
]
