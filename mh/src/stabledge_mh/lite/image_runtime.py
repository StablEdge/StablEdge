"""Image generation components of the Me core, built once per app (§11.4).

The task surface is the server's: :class:`ImageJobApplicationService` for
submit / detail / cancel, :class:`ImageJobWorker` (inside
:class:`~app.lite.image_worker.LiteImageWorker`) for execution and
:class:`ImageGenerationApplicationService` for the provider call, with the
server image adapters built from :data:`IMAGE_PROVIDER_CONFIGS`. Only the
collaborators are local:

* models and keys from ``config.yaml`` (:mod:`app.lite.media_models`);
  the adapters' catalogue indexes follow the configured upstream names, so an
  Ark endpoint id or an Azure deployment name keeps its row's size rules;
* SQLite tasks, the in-memory queue and the in-memory lock / status / cancel /
  idempotency stores (one process, one consumer);
* results stored as local files (:class:`LiteImagePersistService`);
* usage rows in ``usage_record`` (``pricing_status`` ``unpriced``): one row
  per succeeded task (quantity = images), one per failed task.

Me additions on submit (§11.4 four / five / seven): ``MODEL_CAPABILITY_UNSUPPORTED``
with the supported list, ``n`` within the row's ``max_n``, reference images
checked (not read) and the queue limit. References are read and inlined
only when the task runs, so task rows never hold base64.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, fields, replace
from typing import Any

from fastapi import status as http_status

from stabledge_mh.api.dependencies.image_job_runtime_model import ImageJobRuntime
from stabledge_mh.api.dependencies.image_provider_configs import (
    IMAGE_PROVIDER_CONFIGS,
    ImageProviderYamlIndexes,
    build_image_provider_yaml_indexes,
)
from stabledge_mh.application.commands.image_generation_create_command import (
    ImageGenerationCreateCommand,
)
from stabledge_mh.application.commands.image_job_submit_command import ImageJobSubmitCommand
from stabledge_mh.application.dto.image_job import ImageJobSubmitResultDTO
from stabledge_mh.application.services.image_generation_service import ImageGenerationApplicationService
from stabledge_mh.application.services.image_job_application_service import ImageJobApplicationService
from stabledge_mh.config.settings import Settings, get_settings
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.feature_type_enum import FeatureTypeEnum
from stabledge_mh.domain.enums.image_job_kind_enum import kind_to_route_capability
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob
from stabledge_mh.domain.models.image_generation_result import (
    ImageGenerationResult,
    ImagePricing,
    ImageUsage,
)
from stabledge_mh.domain.models.image_pricing_lock import ImagePricingLock
from stabledge_mh.infra.job_queue.in_memory_image_job_infra import (
    InMemoryImageJobCancelStore,
    InMemoryImageJobIdempotencyStore,
    InMemoryImageJobLock,
    InMemoryImageJobStatusStore,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_model import LiteConfig
from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.lite.constants import (
    IMAGE_QUEUE_FULL,
    MEDIA_QUEUE_MAX_UNFINISHED,
    MODALITY_IMAGE,
    MODEL_CAPABILITY_UNSUPPORTED,
    QUANTITY_UNIT_IMAGE,
    USAGE_OUTCOME_ERROR,
    USAGE_OUTCOME_SUCCESS,
)
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.image_tasks import LiteImageTaskRepository
from stabledge_mh.lite.image_worker import LiteImageWorker
from stabledge_mh.lite.media_files import ReferenceInliner, ResultFileWriter
from stabledge_mh.lite.media_models import LiteImageModelRegistry, LiteMediaKeySelector, media_bindings
from stabledge_mh.lite.media_persist import LiteImagePersistService
from stabledge_mh.lite.media_types import MEDIA_TIMEOUT_RANGE, MEDIA_TYPE_CATALOG, catalog_models
from stabledge_mh.lite.registry import LiteCredentialResolver
from stabledge_mh.lite.runtime import LiteRuntime
from stabledge_mh.lite.task_queues import LiteImageJobQueue
from stabledge_mh.lite.task_rows import NO_TASK_USAGE_CONTEXT, TaskUsageContext
from stabledge_mh.lite.usage_store import UsageRow, UsageStore
from stabledge_mh.providers.base import BaseImageGenerationAdapter
from stabledge_mh.services.image_provider_adapter_router import ImageProviderAdapterRouter

logger = get_logger("model_hub.lite.image")

_HTTP_BAD_REQUEST = 400
_DAY_MS = 86_400_000
# The worker's outer budget only has to outlast the longest per-call timeout a
# model may declare; the model's own ``timeout_seconds`` bounds each call.
_WORKER_TIMEOUT_MARGIN_SECONDS = 60
# Upstream image calls may bill: a failed attempt is never retried automatically.
_MAX_ATTEMPTS = 1


# ----- catalogue indexes of the adapters -----


class _LiveIndexes:
    """Adapter catalogue indexes for the current configuration.

    The server keys them by the catalogue's ``provider_model``; a configured
    model may call the same row under another upstream name, so that name is
    indexed too (rebuilt when the configuration object changes).
    """

    def __init__(self, store: ConfigStore) -> None:
        self._store = store
        self._config: LiteConfig | None = None
        self._indexes: ImageProviderYamlIndexes | None = None

    def current(self) -> ImageProviderYamlIndexes:
        config = self._store.current
        if self._indexes is None or config is not self._config:
            entries: list[Any] = []
            for spec in MEDIA_TYPE_CATALOG:
                if spec.modality == MODALITY_IMAGE:
                    entries.extend(row.entry for row in catalog_models(spec.type))
            for binding in media_bindings(config, MODALITY_IMAGE):
                entries.append(replace(binding.row.entry, provider_model=binding.provider_model))
            self._indexes = build_image_provider_yaml_indexes(entries)
            self._config = config
        return self._indexes


class _LiveLookup:
    """``dict.get`` stand-in that reads one field of the current indexes."""

    def __init__(self, indexes: _LiveIndexes, field_name: str) -> None:
        self._indexes = indexes
        self._field = field_name

    def get(self, key: str, default: Any = None) -> Any:
        table: Mapping[str, Any] = getattr(self._indexes.current(), self._field)
        return table.get(key, default)


def _live_indexes(indexes: _LiveIndexes) -> ImageProviderYamlIndexes:
    """Indexes whose ``.get`` reads the current configuration (adapters bind ``.get``)."""
    lookups: dict[str, Any] = {
        item.name: _LiveLookup(indexes, item.name) for item in fields(ImageProviderYamlIndexes)
    }
    return ImageProviderYamlIndexes(**lookups)


def build_image_adapters(
    store: ConfigStore, settings: Settings
) -> dict[ProviderEnum, BaseImageGenerationAdapter]:
    """Server adapters for the providers the image types declare (nothing else is built)."""
    wanted = {spec.provider for spec in MEDIA_TYPE_CATALOG if spec.modality == MODALITY_IMAGE}
    indexes = _live_indexes(_LiveIndexes(store))
    return {
        config.provider: config.adapter_factory(settings, indexes)
        for config in IMAGE_PROVIDER_CONFIGS
        if config.provider in wanted
    }


# ----- usage -----


class LiteImageUsageRepository:
    """:class:`ImageUsageBillingRepository` writing ``usage_record`` rows.

    Success rows come from the generation service; per-attempt failure rows
    are dropped and :meth:`record_task_failure` writes one row per failed task.
    """

    def __init__(
        self, store: UsageStore, config_store: ConfigStore, tasks: LiteImageTaskRepository
    ) -> None:
        self._store = store
        self._config_store = config_store
        self._tasks = tasks

    async def _context(self, task_id: str | None) -> TaskUsageContext:
        return await self._tasks.usage_context(task_id) if task_id else NO_TASK_USAGE_CONTEXT

    async def _insert(self, row: UsageRow) -> None:
        try:
            await self._store.insert(row)
        except Exception:  # noqa: BLE001 - a lost usage row never fails the task
            logger.exception("image usage_record insert failed request_id=%s", row.request_id)

    async def create_image_record(
        self,
        trace_id: str,
        request_id: str,
        provider: str,
        model_id: str,
        model_uuid: str | None,
        provider_model: str,
        usage: ImageUsage,
        user_uuid: str | None = None,
        company_uuid: str | None = None,
        caller_service: str | None = None,
        feature_type: FeatureTypeEnum = FeatureTypeEnum.IMAGE_GENERATION,
        task_id: str | None = None,
        pricing_lock: ImagePricingLock | None = None,
    ) -> ImagePricing | None:
        config = self._config_store.current
        if not config.server.usage_log:
            return None
        context = await self._context(task_id)
        model = config.model(model_id)
        await self._insert(
            UsageRow(
                modality=MODALITY_IMAGE,
                endpoint=feature_type.value,
                model_id=model_id,
                outcome=USAGE_OUTCOME_SUCCESS,
                request_id=request_id,
                trace_id=trace_id,
                provider_id=model.provider if model is not None else None,
                conversation_id=context.conversation_id,
                purpose=context.purpose,
                quantity=str(usage.n_images),
                quantity_unit=QUANTITY_UNIT_IMAGE,
            )
        )
        return None

    async def create_failure_record(self, *args: Any, **kwargs: Any) -> None:
        """Per attempt; the task's single failure row is :meth:`record_task_failure`."""
        return None

    async def record_task_failure(self, job: ImageGenerationJob) -> None:
        config = self._config_store.current
        if not config.server.usage_log:
            return
        context = await self._context(job.job_id)
        model = config.model(job.model_id)
        duration = (
            job.finished_at_ms - job.started_at_ms
            if job.finished_at_ms is not None and job.started_at_ms is not None
            else None
        )
        await self._insert(
            UsageRow(
                modality=MODALITY_IMAGE,
                endpoint=job.kind.value,
                model_id=job.model_id,
                outcome=USAGE_OUTCOME_ERROR,
                request_id=job.request_id,
                trace_id=job.trace_id,
                provider_id=model.provider if model is not None else None,
                conversation_id=context.conversation_id,
                purpose=context.purpose,
                error_code=job.error_code,
                duration_ms=duration,
            )
        )


# ----- services -----


class LiteImageGenerationService(ImageGenerationApplicationService):
    """The server service; local reference files are inlined right before the call."""

    def __init__(self, *args: Any, inliner: ReferenceInliner, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._inliner = inliner

    async def create(self, command: ImageGenerationCreateCommand) -> ImageGenerationResult:
        if command.image_urls:
            try:
                urls = await self._inliner.inline_images(command.image_urls)
            except LiteHttpError as exc:
                # The task fails with the reference error code (FILE_NOT_FOUND, ...).
                raise AppBaseException(
                    code=exc.error_code, message=exc.message, status_code=exc.status_code
                ) from exc
            command = replace(command, image_urls=urls)
        return await super().create(command)


def _snapshot_n(snapshot: Mapping[str, Any]) -> int:
    value = snapshot.get("n")
    return value if isinstance(value, int) and not isinstance(value, bool) else 1


def _snapshot_images(snapshot: Mapping[str, Any]) -> list[str]:
    value = snapshot.get("image_urls")
    return [str(item) for item in value] if isinstance(value, list) else []


class LiteImageJobService(ImageJobApplicationService):
    """The server task service plus the Me submit checks (idempotent replays skip them)."""

    def __init__(
        self,
        *,
        registry: LiteImageModelRegistry,
        tasks: LiteImageTaskRepository,
        inliner: ReferenceInliner,
        queue_limit: int = MEDIA_QUEUE_MAX_UNFINISHED,
        **kwargs: Any,
    ) -> None:
        super().__init__(model_registry=registry, job_repository=tasks, **kwargs)
        self._lite_registry = registry
        self._tasks = tasks
        self._inliner = inliner
        self._queue_limit = queue_limit

    async def submit(self, command: ImageJobSubmitCommand) -> ImageJobSubmitResultDTO:
        if command.idempotency_key and await self._tasks.find_by_idempotency(
            caller_service=command.billing_identity.caller_service,
            idempotency_key=command.idempotency_key,
        ):
            return await super().submit(command)  # replays the original task
        binding = self._lite_registry.binding(command.model_id)
        if binding is None:
            return await super().submit(command)  # the server's MODEL_NOT_FOUND
        capability = kind_to_route_capability(command.kind)
        supported = list(binding.row.capabilities)
        if capability.value not in supported:
            raise LiteHttpError(
                _HTTP_BAD_REQUEST,
                MODEL_CAPABILITY_UNSUPPORTED,
                f"image model '{command.model_id}' does not support '{capability.value}'",
                details={
                    "model_id": command.model_id,
                    "capability": capability.value,
                    "supported": supported,
                },
            )
        n = _snapshot_n(command.request_snapshot)
        if binding.row.max_n is not None and n > binding.row.max_n:
            raise ValidationException(
                f"n must be at most {binding.row.max_n} for image model '{command.model_id}'",
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=http_status.HTTP_400_BAD_REQUEST,
            )
        await self._inliner.check_images(_snapshot_images(command.request_snapshot))
        if await self._tasks.count_unfinished() >= self._queue_limit:
            raise AppBaseException(
                code=IMAGE_QUEUE_FULL,
                message="too many unfinished image tasks; retry shortly",
                status_code=http_status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return await super().submit(command)


# ----- assembly -----


@dataclass(eq=False)
class LiteImage:
    """Everything the image routes and the lifespan need."""

    registry: LiteImageModelRegistry
    tasks: LiteImageTaskRepository
    service: LiteImageJobService
    worker: LiteImageWorker
    usage: LiteImageUsageRepository

    async def start(self) -> int:
        return await self.worker.start()

    async def stop(self) -> None:
        await self.worker.stop()

    async def purge_finished(self, retention_days: int) -> int:
        cutoff = int(time.time() * 1000) - retention_days * _DAY_MS
        return await self.tasks.purge_finished_before(cutoff)


def _worker_settings(settings: Settings) -> Settings:
    """Outer budget above the longest model timeout; the lock outlives the budget
    (same ordering the server checks in ``image_job_timeout_budget``)."""
    timeout = MEDIA_TIMEOUT_RANGE[1] + _WORKER_TIMEOUT_MARGIN_SECONDS
    lock_ttl = timeout + _WORKER_TIMEOUT_MARGIN_SECONDS
    return settings.model_copy(
        update={
            "image_job_provider_timeout_seconds": timeout,
            "image_job_lock_ttl_seconds": max(settings.image_job_lock_ttl_seconds, lock_ttl),
            "image_job_reclaim_min_idle_ms": max(
                settings.image_job_reclaim_min_idle_ms, (lock_ttl + 1) * 1000
            ),
        }
    )


def _concurrency_for(registry: LiteImageModelRegistry) -> Callable[[str], int]:
    def limit(model_id: str) -> int:
        binding = registry.binding(model_id)
        return binding.concurrency if binding is not None else 1

    return limit


def build_lite_image(runtime: LiteRuntime, resolver: LiteCredentialResolver) -> LiteImage:
    """Construct every component; no I/O."""
    settings = _worker_settings(get_settings())
    store = runtime.config_store
    registry = LiteImageModelRegistry(store)
    tasks = LiteImageTaskRepository(runtime.db)
    usage = LiteImageUsageRepository(runtime.usage_store, store, tasks)
    inliner = ReferenceInliner(runtime.file_repository, runtime.file_storage)
    generation = LiteImageGenerationService(
        image_model_registry_service=registry,
        image_api_key_selector=LiteMediaKeySelector(store, resolver, MODALITY_IMAGE),
        image_provider_adapter_router=ImageProviderAdapterRouter(
            image_adapters=build_image_adapters(store, settings)
        ),
        image_usage_billing_repository=usage,
        image_oss_persist_service=LiteImagePersistService(
            ResultFileWriter(runtime.file_repository, runtime.file_storage)
        ),
        image_rate_limiter=None,
        inliner=inliner,
    )
    queue = LiteImageJobQueue()
    status_store = InMemoryImageJobStatusStore()
    cancel_store = InMemoryImageJobCancelStore()
    idempotency_store = InMemoryImageJobIdempotencyStore()
    service = LiteImageJobService(
        registry=registry,
        tasks=tasks,
        inliner=inliner,
        job_queue=queue,
        status_store=status_store,
        cancel_store=cancel_store,
        idempotency_store=idempotency_store,
        hot_status_ttl_seconds=settings.image_job_hot_status_ttl_seconds,
        cancel_ttl_seconds=settings.image_job_cancel_ttl_seconds,
        idempotency_ttl_seconds=settings.image_job_idempotency_ttl_seconds,
        default_max_attempts=_MAX_ATTEMPTS,
        pricing_lock_resolver=None,
        size_router=None,
    )
    job_runtime = ImageJobRuntime(
        settings=settings,
        job_repository=tasks,
        job_queue=queue,
        status_store=status_store,
        cancel_store=cancel_store,
        idempotency_store=idempotency_store,
        job_lock=InMemoryImageJobLock(),
        model_registry=registry,
        image_generation_service=generation,
    )
    worker = LiteImageWorker(
        runtime=job_runtime,
        queue=queue,
        repository=tasks,
        concurrency_for=_concurrency_for(registry),
        on_failed=usage.record_task_failure,
    )
    return LiteImage(registry=registry, tasks=tasks, service=service, worker=worker, usage=usage)


__all__ = [
    "LiteImage",
    "LiteImageGenerationService",
    "LiteImageJobService",
    "LiteImageUsageRepository",
    "build_image_adapters",
    "build_lite_image",
]
