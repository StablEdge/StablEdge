"""Use-case orchestration for asynchronous ASR tasks.

Migrated from ``funasr_api1.py``: submit saves the audio locally and records a
``waiting`` task; a coroutine per task waits for one of its model's slots,
claims the task, runs the blocking recognition call in the thread pool and
writes the result back. Task semantics (status values, cancel rules, stats counters)
are kept as in the original service. Changes against it: company isolation,
trace-aware logging, one timing log line per finished task, task ids
that are regenerated instead of overwriting another task, an atomic
``waiting`` -> ``processing`` start so an acknowledged cancel is never followed
by a result, and a failed task's ``error`` limited to gateway-authored text
(raw detail only in the log).

Tasks live in the shared ``asr_task`` table:
every gateway process sees every task, finished tasks stay visible for
``ASR_TASK_EXPIRE_MINUTES`` (a query condition instead of deletion),
and each process keeps a lease on its in-flight tasks so a crashed process's
tasks are failed by a surviving one instead of hanging forever.

Multi-engine: submit
resolves the caller's ``model`` (``funasr`` when absent) through the registry,
checks its capabilities, address and declared limits, and records it on the
task. Each model has its own gate plus per-row slots; a run walks the
caller company's rows in failover order on the event loop, takes the first
untried row with a free slot, retries an ``AsrUpstreamTransientException`` on
the same row and moves on only after a ``RetryableProviderException``.
Every upstream call runs in the thread pool with its row's own timeout.
This service only knows the registry / selector / router / adapter protocols
and never branches on a provider.

Hardening: a model's tasks waiting for
its slots in this process are limited to its slots times
``ASR_TASK_QUEUE_LIMIT_PER_SLOT`` (beyond that submit returns 503
``ASR_TASK_QUEUE_FULL`` before the audio is saved), and cancelling a task
that still waits for its gate here stops its coroutine, which frees the place
at once; while tasks are queued, a check every
``ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS`` (and the maintenance loop) stops
such a coroutine too once its row was cancelled through another process or
reclaimed (R24). A task's audio file is
deleted when its coroutine ends, and the maintenance loop also removes audio
files left behind for more than ``ASR_STALE_AUDIO_MAX_AGE_SECONDS``; a task
this worker could not start is logged with the status it really has.

Upstream relief (migration 116): submit stores a
reuse key (sha256 over the audio content sha256, model, route and options);
before waiting for its gate a task takes the result of the newest identical
task of its company completed within ``ASR_TASK_REUSE_WINDOW_HOURS`` instead
of calling the upstream. ``/is_running`` answers ``busy`` without calling
FunASR while any gateway process has a ``funasr`` task in ``processing``.

One limit across processes: a model's concurrency (the sum
of its rows' ``max_concurrency``) bounds its ``processing`` tasks in all
gateway processes together. Past its gate here, a task starts only through
``start_if_capacity``; while the model is full it asks again every
``ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS``, one task of the model at a time in
this process (local FIFO). Once started it looks for an identical completed
task once more, so a duplicate that waited behind the original takes its
result. The audio digest of the reuse key is taken while the audio is saved.

Usage and list price (migration 117): a completed task, reused or not,
carries its billable seconds (the gateway's reading of the saved audio) and
the list price of its model's bound ``audio`` rule from the pricer; the
charged amount is 0 while that rule's charge switch is off (the default,
migration 124) and the list price once it is on; nothing is deducted here.
The repository stores both with the
terminal write and records one ``multimedia_usage`` row in the same
transaction. Pricing never fails a task: a missing rule or a failed lookup
only leaves the list price empty. Failed and cancelled tasks record none.
"""

from __future__ import annotations

import asyncio
import contextvars
import functools
import hashlib
import json
import time
from collections.abc import Awaitable, Callable
from concurrent.futures import Executor
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TypeVar

from stabledge_mh.application.commands.asr_task_submit_command import AsrTaskSubmitCommand
from stabledge_mh.application.services.asr_row_slots import AsrRowSlots
from stabledge_mh.config.asr_constants import (
    ASR_AUDIO_SECONDS_SOURCE_GATEWAY_PROBE,
    ASR_DEFAULT_MODEL_ID,
    ASR_ID_MAX_ATTEMPTS,
    ASR_MODEL_DURATION_TOO_LONG_MESSAGE,
    ASR_MODEL_FILE_TOO_LARGE_MESSAGE,
    ASR_MODEL_FORMAT_UNSUPPORTED_MESSAGE,
    ASR_MODEL_NOT_CONFIGURED_MESSAGE,
    ASR_MODEL_TASK_TYPE_UNSUPPORTED_MESSAGE,
    ASR_RANDOM_ID_CHARS,
    ASR_RANDOM_ID_LENGTH,
    ASR_RESULT_SCHEMA_VERSION,
    ASR_SAME_ROW_ATTEMPTS,
    ASR_SAME_ROW_RETRY_BACKOFF_SECONDS,
    ASR_SERVICE_BUSY_STATUS,
    ASR_STALE_AUDIO_MAX_AGE_SECONDS,
    ASR_TASK_CANCELLED_ERROR,
    ASR_TASK_EXPIRE_MINUTES,
    ASR_TASK_FAILED_ERROR,
    ASR_TASK_FINISH_WRITE_ATTEMPTS,
    ASR_TASK_FINISH_WRITE_BACKOFF_SECONDS,
    ASR_TASK_ID_PREFIX,
    ASR_TASK_INTERRUPTED_ERROR,
    ASR_TASK_LEASE_RENEW_CHUNK_SIZE,
    ASR_TASK_LEASE_SECONDS,
    ASR_TASK_LOG_ERROR_MAX_CHARS,
    ASR_TASK_LOGGER,
    ASR_TASK_MAINTENANCE_INTERVAL_SECONDS,
    ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS,
    ASR_TASK_QUEUE_LIMIT_PER_SLOT,
    ASR_TASK_REUSE_WINDOW_HOURS,
)
from stabledge_mh.domain.enums.asr_task_start_result_enum import AsrTaskStartResultEnum
from stabledge_mh.domain.enums.asr_task_status_enum import AsrTaskStatusEnum
from stabledge_mh.domain.enums.asr_unpriced_reason_enum import AsrUnpricedReasonEnum
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.asr_task_exception import (
    AsrTaskNotFoundException,
    AsrTaskQueueFullException,
    AsrUpstreamTransientException,
)
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.domain.exceptions.retryable import RetryableProviderException
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.asr_model import AsrModelConfig, AsrUpstreamRow
from stabledge_mh.domain.models.asr_task import (
    AsrRecognitionOptions,
    AsrServiceStatus,
    AsrTask,
    AsrTaskListing,
    AsrTaskOutcome,
    AsrTaskPricing,
    AsrTaskResult,
    AsrTaskStats,
    AsrTaskUsage,
)
from stabledge_mh.domain.models.caller_identity import BillingIdentity
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.infra.storage.asr_audio_storage import AsrAudioStorage, AsrSavedAudio
from stabledge_mh.providers.asr.asr_provider_adapter_router import AsrProviderAdapterRouter
from stabledge_mh.providers.asr.base_asr_adapter import AsrStatusAdapter, BaseAsrAdapter
from stabledge_mh.repo.asr_task_repository import AsrTaskRepository
from stabledge_mh.services.asr_pricing_calculator import AsrUsagePricer, unpriced_asr_pricing
from stabledge_mh.services.sql_asr_credential_selector import AsrCredentialSelector
from stabledge_mh.services.sql_asr_model_registry_service import AsrModelRegistry
from stabledge_mh.utils.uuid_util import new_timestamped_id

logger = get_logger(ASR_TASK_LOGGER)

_HTTP_BAD_REQUEST = 400
_T = TypeVar("_T")
# Original counter keys. ``waiting`` / ``cancelled`` tasks are not counted,
# exactly like the original service (kept unchanged).
_STATS_KEYS = ("pending", "processing", "completed", "failed")


@dataclass(frozen=True, slots=True)
class _BlockingOutcome:
    """Recognition outcome handed to the terminal write (never stored).

    ``reused_from_task_id`` names the task whose result was taken.
    """

    result: AsrTaskResult | None
    cause: Exception | None
    audio_seconds: float | None
    reused_from_task_id: str | None = None


@dataclass(frozen=True, slots=True)
class _ModelSlots:
    """One model's gate and row slots in this process.

    ``size`` (the gate) and each row's limit are fixed until a restart.
    ``size`` is also the model's limit of ``processing`` tasks in all
    processes together; ``capacity_lock`` lets one task of the model at a
    time ask for such a place, in arrival order (16.6).
    """

    semaphore: asyncio.Semaphore
    size: int
    rows: AsrRowSlots
    capacity_lock: asyncio.Lock


@dataclass(frozen=True, slots=True)
class _UpstreamPlan:
    """Adapter and rows picked right before a run (SQL on the loop, none in threads)."""

    adapter: BaseAsrAdapter
    rows: tuple[AsrUpstreamRow, ...]


@dataclass(frozen=True, slots=True)
class _ReuseSource:
    """Completed task whose result an identical submission takes."""

    task_id: str
    result: AsrTaskResult


def _reuse_key(command: AsrTaskSubmitCommand, model_id: str, audio_sha256: str) -> str:
    """sha256 over everything that decides a result: the audio content,
    the model, the route and the five recognition options. The company is a
    separate condition of the lookup. The result schema version keeps results
    stored without newer fields (``start_ms``) from being reused.
    """
    options = command.options
    material = json.dumps(
        [
            ASR_RESULT_SCHEMA_VERSION,
            audio_sha256,
            model_id,
            command.task_type.value,
            options.language,
            options.batch_size_s,
            options.merge_length_s,
            options.merge_vad,
            options.use_itn,
        ],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def _bad_request(message: str) -> ValidationException:
    return ValidationException(
        message=message, code=ErrorCodeEnum.VALIDATION_ERROR, status_code=_HTTP_BAD_REQUEST
    )


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _visible_after() -> datetime:
    """Finished tasks older than this are no longer returned."""
    return _utc_now() - timedelta(minutes=ASR_TASK_EXPIRE_MINUTES)


def _lease_until() -> datetime:
    return _utc_now() + timedelta(seconds=ASR_TASK_LEASE_SECONDS)


def _stats_from_counts(counts: dict[AsrTaskStatusEnum, int]) -> AsrTaskStats:
    by_value = {status.value: count for status, count in counts.items()}
    return AsrTaskStats(**{key: by_value.get(key, 0) for key in _STATS_KEYS})


def _parse_status_filter(raw: str) -> AsrTaskStatusEnum:
    try:
        return AsrTaskStatusEnum(raw.lower())
    except ValueError as exc:
        raise _bad_request(f"无效的状态值: {raw}") from exc


def _seconds_since(iso_timestamp: str) -> float:
    return (datetime.now() - datetime.fromisoformat(iso_timestamp)).total_seconds()


def _public_error(error: Exception) -> str:
    """Caller-visible task ``error``: gateway-authored messages only.

    Anything else (``OSError`` with a local path, an unexpected bug) becomes a
    fixed text so paths and upstream internals never reach the caller.
    """
    if isinstance(error, AppBaseException):
        return error.message
    return ASR_TASK_FAILED_ERROR


def _error_diagnostic(error: Exception) -> str:
    """Log-only error text: the message plus the raw upstream detail, one line."""
    upstream = getattr(error, "upstream_error", None)
    detail = upstream.get("detail") if isinstance(upstream, dict) else None
    text = str(error) if detail is None else f"{error} | detail={detail}"
    return " ".join(text.split())


def _short_diagnostic(error: Exception) -> str:
    return _error_diagnostic(error)[:ASR_TASK_LOG_ERROR_MAX_CHARS]


def _log_attempt_failed(
    task: AsrTask, row: AsrUpstreamRow, error: RetryableProviderException
) -> None:
    """One row failed retryably; ``key_id`` (row uuid) only, never the key."""
    logger.warning(
        "asr upstream attempt failed task_id=%s model_id=%s key_id=%s error_code=%s error=%s "
        "trace_id=%s request_id=%s",
        task.task_id,
        task.model_id,
        row.key_id,
        error.code,
        _short_diagnostic(error),
        task.trace_id,
        task.request_id,
    )


def _log_same_row_retry(
    task: AsrTask,
    row: AsrUpstreamRow,
    error: AsrUpstreamTransientException,
    *,
    attempt: int,
    delay_seconds: float,
) -> None:
    """A transient failure is retried on the same row; never the key."""
    logger.warning(
        "asr upstream transient failure, retrying same row task_id=%s model_id=%s key_id=%s "
        "attempt=%d delay_seconds=%s error_code=%s error=%s trace_id=%s request_id=%s",
        task.task_id,
        task.model_id,
        row.key_id,
        attempt,
        delay_seconds,
        error.code,
        _short_diagnostic(error),
        task.trace_id,
        task.request_id,
    )


def _outcome_of(blocking: _BlockingOutcome) -> AsrTaskOutcome:
    """Worker result -> terminal write (``completed`` with result, or ``failed``)."""
    error = blocking.cause
    if error is None:
        return AsrTaskOutcome(
            status=AsrTaskStatusEnum.COMPLETED,
            result=blocking.result,
            audio_seconds=blocking.audio_seconds,
        )
    return AsrTaskOutcome(
        status=AsrTaskStatusEnum.FAILED,
        error_code=error.code if isinstance(error, AppBaseException) else None,
        error_message=_public_error(error),
        audio_seconds=blocking.audio_seconds,
    )


def _log_finished(
    task: AsrTask,
    status: AsrTaskStatusEnum,
    error: Exception | None,
    *,
    queued_seconds: float,
    process_seconds: float,
    audio_seconds: float | None,
) -> None:
    """One timing line per finished task; never audio content or URLs."""
    rtf = round(process_seconds / audio_seconds, 4) if audio_seconds else None
    log = logger.info if error is None else logger.warning
    log(
        "asr task finished task_id=%s task_type=%s model_id=%s status=%s queue_ms=%.0f "
        "process_ms=%.0f audio_seconds=%s rtf=%s error_type=%s error=%s trace_id=%s "
        "request_id=%s",
        task.task_id,
        task.task_type.value,
        task.model_id,
        status.value,
        queued_seconds * 1000,
        process_seconds * 1000,
        None if audio_seconds is None else round(audio_seconds, 2),
        rtf,
        None if error is None else type(error).__name__,
        None if error is None else _short_diagnostic(error),
        task.trace_id,
        task.request_id,
    )


def _log_unstarted(task: AsrTask, status: AsrTaskStatusEnum, error: Exception | None) -> None:
    """Timing line of a task this worker did not start: all of it was queued."""
    _log_finished(
        task,
        status,
        error,
        queued_seconds=_seconds_since(task.created_at),
        process_seconds=0.0,
        audio_seconds=None,
    )


def _log_usage(task: AsrTask, usage: AsrTaskUsage) -> None:
    """One line per recorded usage (migration 117); ``waived`` says if it is charged."""
    pricing = usage.pricing
    logger.info(
        "asr task usage recorded task_id=%s model_id=%s audio_seconds=%s list_amount=%s "
        "currency=%s amount=%s waived=%s unpriced_reason=%s reused_from_task_id=%s "
        "trace_id=%s request_id=%s",
        task.task_id,
        task.model_id,
        usage.audio_seconds,
        pricing.list_amount,
        pricing.currency,
        pricing.amount,
        pricing.waived,
        None if pricing.unpriced_reason is None else pricing.unpriced_reason.value,
        usage.reused_from_task_id,
        task.trace_id,
        task.request_id,
    )


class AsrTaskApplicationService:
    """Submit, execute, query and cancel ASR tasks."""

    def __init__(
        self,
        *,
        repository: AsrTaskRepository,
        audio_storage: AsrAudioStorage,
        registry: AsrModelRegistry,
        credential_selector: AsrCredentialSelector,
        adapter_router: AsrProviderAdapterRouter,
        status_adapter: AsrStatusAdapter,
        executor: Executor,
        default_slots: int,
        worker_id: str,
        pricer: AsrUsagePricer | None = None,
    ) -> None:
        """
        :param status_adapter: answers ``/is_running`` with the ``funasr`` rows.
        :param executor: runs the blocking upstream calls of every model; sized
            ``ASR_TASK_MAX_THREADS`` with threads created on demand, so each
            model's slots (not the pool) limit its upstream concurrency.
        :param default_slots: list ``max_workers`` when ``funasr`` has no slots
            yet and its configuration cannot be read.
        :param worker_id: this process's lease owner id (``host:pid:random``).
        :param pricer: list price of completed tasks (migration 117); ``None``
            records usage without a price (``pricing_disabled``).
        """
        self._repository = repository
        self._audio_storage = audio_storage
        self._registry = registry
        self._credential_selector = credential_selector
        self._adapter_router = adapter_router
        self._status_adapter = status_adapter
        self._executor = executor
        self._default_slots = default_slots
        self._worker_id = worker_id
        self._pricer = pricer
        # model_id -> slots, created on the model's first submit in this process.
        self._slots: dict[str, _ModelSlots] = {}
        # Task coroutines of this process: holds the references (no GC) and is
        # the set of leases to renew.
        self._inflight: dict[str, asyncio.Task[None]] = {}
        # task_id -> saved audio of an in-flight task (spared by the stale sweep).
        self._audio_paths: dict[str, str] = {}
        # model_id -> submits and tasks of this process not yet holding one of
        # the model's slots; task_id -> task of the spawned ones.
        self._queued: dict[str, int] = {}
        self._queue_places: dict[str, AsrTask] = {}
        self._maintenance: asyncio.Task[None] | None = None
        self._queue_check: asyncio.Task[None] | None = None
        # Last upstream ``/is_running`` answer of this process (busy reply).
        self._last_service_status: AsrServiceStatus | None = None

    async def submit(self, command: AsrTaskSubmitCommand) -> AsrTask:
        """Resolve the model, save and check the audio, record a ``waiting`` task.

        Order: model 404 -> route 400 -> address
        ``CONFIG_ERROR`` -> queue place 503 -> save audio -> model limits 400
        (audio discarded) -> insert -> start. A failed submit frees its place.
        """
        model = await self._resolve_model(command)
        self._join_queue(model, command)
        try:
            task, audio_path = await self._record(command, model)
        except BaseException:  # incl. cancellation on client disconnect
            self._leave_queue(model.model_id)
            raise
        self._spawn(task, model, audio_path, command.options)
        logger.info(
            "asr task queued task_id=%s task_type=%s model_id=%s worker_id=%s trace_id=%s "
            "request_id=%s",
            task.task_id,
            task.task_type.value,
            task.model_id,
            self._worker_id,
            task.trace_id,
            task.request_id,
        )
        return task

    async def list_tasks(
        self, *, status: str | None, limit: int, billing_identity: BillingIdentity
    ) -> AsrTaskListing:
        """Return the caller company's visible tasks, newest first, at most ``limit``.

        ``stats`` counts every visible task of the company, before the status
        filter, as in the original service.
        """
        wanted = _parse_status_filter(status) if status else None
        visible_after = _visible_after()
        company_uuid = billing_identity.company_uuid
        counts = await self._repository.count_visible_by_status(
            company_uuid=company_uuid, visible_after=visible_after
        )
        tasks = await self._repository.list_visible(
            company_uuid=company_uuid, visible_after=visible_after, status=wanted, limit=limit
        )
        return AsrTaskListing(
            tasks=tuple(tasks),
            stats=_stats_from_counts(counts),
            max_workers=await self._funasr_max_workers(company_uuid),
        )

    async def get_task(self, *, task_id: str, billing_identity: BillingIdentity) -> AsrTask:
        """Return one visible task of the caller company or raise 404."""
        task = await self._repository.get_visible(
            task_id, company_uuid=billing_identity.company_uuid, visible_after=_visible_after()
        )
        if task is None:
            raise AsrTaskNotFoundException(task_id)
        return task

    async def cancel_task(self, *, task_id: str, billing_identity: BillingIdentity) -> AsrTask:
        """Cancel a ``waiting`` task of the caller company.

        When the task is queued in this process, its coroutine is stopped as well,
        so its queue place and audio are freed now rather than once its model's
        gate opens. A task queued in another process is stopped by
        that process's next queue check, about a second later (R24), or leaves
        its queue earlier when it reaches the gate there and finds the row
        cancelled. A task past its gate that waits for a place in all
        processes finds the row cancelled at its next ask, within about a
        second (16.6).
        """
        task = await self._repository.cancel_if_waiting(
            task_id,
            company_uuid=billing_identity.company_uuid,
            visible_after=_visible_after(),
            error=ASR_TASK_CANCELLED_ERROR,
            now=_utc_now(),
        )
        if task_id in self._queue_places:
            # One loop turn later: a coroutine cancelled before its first step
            # would skip the ``finally`` that deletes its audio.
            asyncio.get_running_loop().call_soon(
                self._stop_queued_runner, task, AsrTaskStatusEnum.CANCELLED
            )
        return task

    def _stop_queued_runner(self, task: AsrTask, status: AsrTaskStatusEnum) -> None:
        """Stop a finished task's coroutine while it still waits for the gate.

        ``status`` is what the row holds now (``cancelled``, or ``failed`` after
        a reclaim) and goes to the timing log. A coroutine that took the gate
        meanwhile is left alone: it finds the row finished and logs that itself.
        One already being stopped (cancel and maintenance both noticed
        it) is neither stopped nor logged again.
        """
        runner = self._inflight.get(task.task_id)
        if runner is None or runner.cancelling() or task.task_id not in self._queue_places:
            return
        runner.cancel()
        _log_unstarted(task, status, None)

    async def get_service_status(self) -> AsrServiceStatus:
        """Forward the liveness payload of the first ``funasr`` row (no failover / retry).

        While any gateway process has a ``funasr`` task in ``processing`` the
        upstream is recognizing and would only answer after it,
        so ``busy`` is returned without calling it; ``model`` / ``device``
        repeat this process's last upstream answer (empty before one). A failed
        busy check falls back to forwarding. The route requires the signed
        company claim but the answer is not company specific: ``funasr`` has
        no company allow-list.
        """
        if await self._funasr_busy():
            return self._busy_status()
        model = await self._registry.get_model_config(ASR_DEFAULT_MODEL_ID, company_uuid=None)
        rows = await self._credential_selector.select(model, company_uuid=None)
        status = await self._status_adapter.get_status(credential=rows[0].credential)
        self._last_service_status = status
        return status

    async def _funasr_busy(self) -> bool:
        """Whether a ``funasr`` task with a live lease is in ``processing`` in any
        process (a dead process's task stops counting once its lease lapses)."""
        try:
            return await self._repository.has_processing(
                model_id=ASR_DEFAULT_MODEL_ID, now=_utc_now()
            )
        except Exception as exc:  # the busy reply is a shortcut: forward instead
            logger.debug("asr busy check failed error_type=%s", type(exc).__name__)
            return False

    def _busy_status(self) -> AsrServiceStatus:
        last = self._last_service_status
        return AsrServiceStatus(
            status=ASR_SERVICE_BUSY_STATUS,
            model_loaded=True,
            model="" if last is None else last.model,
            device="" if last is None else last.device,
        )

    def start_maintenance(self) -> None:
        """Start the lease renew / reclaim loop and the queue check loop (R24)
        on the running event loop.

        Only schedules coroutines (never raises, no I/O); a second call while
        a loop is alive does not start it again.
        """
        if self._maintenance is None or self._maintenance.done():
            self._maintenance = asyncio.create_task(
                self._maintenance_loop(), name="asr-task-maintenance"
            )
        if self._queue_check is None or self._queue_check.done():
            self._queue_check = asyncio.create_task(
                self._queue_check_loop(), name="asr-task-queue-check"
            )

    async def shutdown(self) -> None:
        """Stop this process's ASR work; call before disposing engines.

        Order: stop the maintenance and queue check loops -> mark own active
        tasks interrupted (only when there are in-flight tasks, so idle
        processes never touch the database) -> cancel task coroutines one loop
        turn later (each deletes its audio as it ends) -> close the thread pool
        without waiting.
        """
        await self._stop_maintenance()
        if self._inflight:
            await self._fail_owned_active()
        runners = list(self._inflight.values())
        if runners:
            # One loop turn first, like ``cancel_task``: a coroutine cancelled
            # before its first step would skip the ``finally`` that deletes its audio.
            await asyncio.sleep(0)
        for runner in runners:
            runner.cancel()
        if runners:
            await asyncio.wait(runners)
        self._executor.shutdown(wait=False, cancel_futures=True)

    async def _funasr_max_workers(self, company_uuid: str) -> int:
        """List ``max_workers``: the size of ``funasr``'s slots; before its first
        task, the configured value they will be sized with (7.11). A failed
        read reports ``default_slots``: the number is informational.
        """
        slots = self._slots.get(ASR_DEFAULT_MODEL_ID)
        if slots is not None:
            return slots.size
        try:
            model = await self._registry.get_model_config(
                ASR_DEFAULT_MODEL_ID, company_uuid=company_uuid
            )
        except Exception as exc:  # never fail the listing for it
            logger.debug("asr max_workers read failed error_type=%s", type(exc).__name__)
            return self._default_slots
        return model.concurrency

    async def _resolve_model(self, command: AsrTaskSubmitCommand) -> AsrModelConfig:
        """Submit steps 1-3: the model exists for the caller company, serves this
        route and has an address (a company outside the allow-list gets 404)."""
        company_uuid = command.billing_identity.company_uuid
        model = await self._registry.get_model_config(command.model_id, company_uuid=company_uuid)
        if command.task_type not in model.task_types:
            raise _bad_request(
                ASR_MODEL_TASK_TYPE_UNSUPPORTED_MESSAGE.format(
                    model_id=model.model_id, task_type=command.task_type.value
                )
            )
        await self._credential_selector.select(model, company_uuid=company_uuid)
        return model

    async def _check_constraints(
        self, command: AsrTaskSubmitCommand, model: AsrModelConfig, audio_path: str
    ) -> None:
        """Apply the model's declared limits to the saved audio."""
        constraints = model.constraints
        suffix = Path(audio_path).suffix.lower()
        if constraints.formats is not None and suffix not in constraints.formats:
            raise _bad_request(
                ASR_MODEL_FORMAT_UNSUPPORTED_MESSAGE.format(
                    model_id=model.model_id, suffix=suffix.lstrip(".")
                )
            )
        limit_bytes = constraints.max_file_size_bytes
        if limit_bytes is not None:
            size = await asyncio.to_thread(self._audio_storage.size_bytes, audio_path)
            if size > limit_bytes:
                raise _bad_request(
                    ASR_MODEL_FILE_TOO_LARGE_MESSAGE.format(
                        model_id=model.model_id, limit=constraints.max_file_size_mb
                    )
                )
        if constraints.max_duration_seconds is not None:
            await self._check_duration(command, model, audio_path, constraints.max_duration_seconds)

    async def _check_duration(
        self,
        command: AsrTaskSubmitCommand,
        model: AsrModelConfig,
        audio_path: str,
        limit_seconds: float,
    ) -> None:
        """An unreadable duration is let through; the upstream then decides."""
        duration = await asyncio.to_thread(self._audio_storage.duration_seconds, audio_path)
        if duration is None:
            logger.warning(
                "asr audio duration unknown, limit left to upstream model_id=%s "
                "limit_seconds=%s trace_id=%s request_id=%s",
                model.model_id,
                limit_seconds,
                command.trace_id,
                command.request_id,
            )
            return
        if duration > limit_seconds:
            raise _bad_request(
                ASR_MODEL_DURATION_TOO_LONG_MESSAGE.format(
                    model_id=model.model_id, limit=f"{limit_seconds:g}"
                )
            )

    def _join_queue(self, model: AsrModelConfig, command: AsrTaskSubmitCommand) -> None:
        """Take one of the model's queue places in this process or raise 503."""
        limit = self._slots_for(model).size * ASR_TASK_QUEUE_LIMIT_PER_SLOT
        queued = self._queued.get(model.model_id, 0)
        if queued >= limit:
            logger.warning(
                "asr task queue full model_id=%s queued=%d limit=%d worker_id=%s trace_id=%s "
                "request_id=%s",
                model.model_id,
                queued,
                limit,
                self._worker_id,
                command.trace_id,
                command.request_id,
            )
            raise AsrTaskQueueFullException()
        self._queued[model.model_id] = queued + 1

    def _leave_queue(self, model_id: str) -> None:
        remaining = self._queued.get(model_id, 0) - 1
        if remaining > 0:
            self._queued[model_id] = remaining
        else:
            self._queued.pop(model_id, None)

    def _release_queue_place(self, task_id: str) -> None:
        """Free a spawned task's place once; a second call does nothing."""
        task = self._queue_places.pop(task_id, None)
        if task is not None:
            self._leave_queue(task.model_id)

    async def _record(
        self, command: AsrTaskSubmitCommand, model: AsrModelConfig
    ) -> tuple[AsrTask, str]:
        """Save and check the audio, then insert the ``waiting`` row.

        The reuse key comes from the digest taken while the audio was
        written (16.6), so the file is not read again for it.
        """
        saved = await self._prepare_audio_input(command)
        try:
            await self._check_constraints(command, model, saved.path)
            reuse_key = _reuse_key(command, model.model_id, saved.sha256)
            task = await self._create_task(command, model, reuse_key)
        except Exception:
            await asyncio.to_thread(self._audio_storage.discard, saved.path)
            raise
        return task, saved.path

    async def _prepare_audio_input(self, command: AsrTaskSubmitCommand) -> AsrSavedAudio:
        if command.audio_file is not None and command.audio_url:
            raise _bad_request("请只上传文件或填写 URL 之一")
        if command.audio_file is not None:
            return await self._audio_storage.save_upload(command.audio_file)
        if not command.audio_url:
            raise _bad_request("必须提供音频文件或音频 URL")
        return await self._audio_storage.download(command.audio_url)

    async def _create_task(
        self, command: AsrTaskSubmitCommand, model: AsrModelConfig, reuse_key: str
    ) -> AsrTask:
        """Insert a ``waiting`` task; a clashing id is regenerated, never reused."""
        identity = command.billing_identity
        for _ in range(ASR_ID_MAX_ATTEMPTS):
            task_id = new_timestamped_id(
                ASR_TASK_ID_PREFIX,
                alphabet=ASR_RANDOM_ID_CHARS,
                random_length=ASR_RANDOM_ID_LENGTH,
            )
            task = await self._repository.create(
                AsrTask(
                    task_id=task_id,
                    task_type=command.task_type,
                    status=AsrTaskStatusEnum.PENDING,
                    created_at=datetime.now().isoformat(),
                    user_uuid=identity.user_uuid,
                    company_uuid=identity.company_uuid,
                    caller_service=identity.caller_service,
                    trace_id=command.trace_id,
                    request_id=command.request_id,
                    model_id=model.model_id,
                    provider=model.provider.value,
                    reuse_key=reuse_key,
                ),
                worker_id=self._worker_id,
                lease_expires_at=_lease_until(),
            )
            if task is not None:
                return task
        raise RuntimeError("could not allocate a unique ASR task id")

    def _slots_for(self, model: AsrModelConfig) -> _ModelSlots:
        """The model's slots; sized on first use, so changes need a restart (7.11)."""
        slots = self._slots.get(model.model_id)
        if slots is None:
            slots = _ModelSlots(
                asyncio.Semaphore(model.concurrency),
                model.concurrency,
                AsrRowSlots(),
                asyncio.Lock(),
            )
            self._slots[model.model_id] = slots
            logger.info(
                "asr model slots created model_id=%s slots=%d worker_id=%s "
                "(max_concurrency changes apply after a restart)",
                model.model_id,
                model.concurrency,
                self._worker_id,
            )
        return slots

    def _spawn(
        self,
        task: AsrTask,
        model: AsrModelConfig,
        audio_path: str,
        options: AsrRecognitionOptions,
    ) -> None:
        """Start the task coroutine and register it as in flight (no ``await``).

        The submit's queue place passes to the task. The done callback drops the
        bookkeeping even for a coroutine cancelled before it ever ran.
        """
        task_id = task.task_id
        slots = self._slots_for(model)
        runner = asyncio.create_task(
            self._execute(task, model, slots, audio_path, options), name=f"asr-task-{task_id}"
        )
        self._inflight[task_id] = runner
        self._audio_paths[task_id] = audio_path
        self._queue_places[task_id] = task
        runner.add_done_callback(lambda _: self._forget(task_id))

    def _forget(self, task_id: str) -> None:
        self._inflight.pop(task_id, None)
        self._audio_paths.pop(task_id, None)
        self._release_queue_place(task_id)

    async def _execute(
        self,
        task: AsrTask,
        model: AsrModelConfig,
        slots: _ModelSlots,
        audio_path: str,
        options: AsrRecognitionOptions,
    ) -> None:
        """Task body: run it in one of its model's slots; the audio is deleted
        however the task ends."""
        try:
            await self._execute_in_slot(task, model, slots, audio_path, options)
        finally:
            await asyncio.to_thread(self._audio_storage.discard, audio_path)

    async def _execute_in_slot(
        self,
        task: AsrTask,
        model: AsrModelConfig,
        slots: _ModelSlots,
        audio_path: str,
        options: AsrRecognitionOptions,
    ) -> None:
        """Take an identical earlier result before the gate, or wait for
        the model's gate (leaving the queue), then for a place in all processes
        (16.6) with no identical task running (16.7), and recognize; log the
        timing."""
        source = await self._reusable_source(task)
        if source is not None:
            # From here on the task logs itself, like one past its gate.
            self._release_queue_place(task.task_id)
            await self._run_and_log(
                task,
                model,
                functools.partial(self._start_now, task),
                functools.partial(self._reused_outcome, task, source, audio_path),
            )
            return
        try:
            await slots.semaphore.acquire()
        finally:
            self._release_queue_place(task.task_id)
        try:
            await self._run_and_log(
                task,
                model,
                functools.partial(self._start_within_capacity, task, slots),
                functools.partial(
                    self._recognize_unless_reused, task, model, slots.rows, audio_path, options
                ),
            )
        finally:
            slots.semaphore.release()

    async def _start_now(self, task: AsrTask) -> bool:
        """Start a task that takes an earlier result: it calls no upstream, so it
        needs no place among the model's running tasks."""
        return await self._repository.start_if_waiting(
            task.task_id, worker_id=self._worker_id, now=_utc_now()
        )

    async def _start_within_capacity(self, task: AsrTask, slots: _ModelSlots) -> bool:
        """Start the task once its model has fewer than ``slots.size`` tasks in
        ``processing`` in all gateway processes (16.6) and no identical task of
        its company is running (16.7).

        One task of the model asks at a time in this process, in arrival order.
        While the model is full the task keeps that turn; a duplicate gives it
        up. Both ask again every ``ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS``, so a
        cancel or a reclaim is noticed at the next ask; a duplicate started
        after its identical task then takes that result (second reuse lookup)
        or, when that task failed, recognizes. A database error propagates: the
        task is logged ``failed`` and its row stays ``waiting`` until the lease
        lapses.

        :return: ``False`` when the row is no longer this worker's ``waiting`` task.
        """
        logged: set[AsrTaskStartResultEnum] = set()
        while True:
            async with slots.capacity_lock:
                result = await self._ask_while_full(task, slots.size, logged)
            if result is not AsrTaskStartResultEnum.DUPLICATE:
                return result is AsrTaskStartResultEnum.STARTED
            self._log_waiting_once(task, slots.size, result, logged)
            await asyncio.sleep(ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS)

    async def _ask_while_full(
        self, task: AsrTask, limit: int, logged: set[AsrTaskStartResultEnum]
    ) -> AsrTaskStartResultEnum:
        """Ask for a place until the answer is not ``FULL``; the caller holds the turn."""
        while True:
            result = await self._repository.start_if_capacity(
                task.task_id,
                worker_id=self._worker_id,
                model_id=task.model_id,
                limit=limit,
                now=_utc_now(),
            )
            if result is not AsrTaskStartResultEnum.FULL:
                return result
            self._log_waiting_once(task, limit, result, logged)
            await asyncio.sleep(ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS)

    def _log_waiting_once(
        self,
        task: AsrTask,
        limit: int,
        reason: AsrTaskStartResultEnum,
        logged: set[AsrTaskStartResultEnum],
    ) -> None:
        """One line per task and reason (``FULL`` / ``DUPLICATE``), not one per ask."""
        if reason in logged:
            return
        logged.add(reason)
        if reason is AsrTaskStartResultEnum.FULL:
            logger.info(
                "asr task waiting for model capacity task_id=%s model_id=%s limit=%d "
                "worker_id=%s trace_id=%s request_id=%s",
                task.task_id,
                task.model_id,
                limit,
                self._worker_id,
                task.trace_id,
                task.request_id,
            )
            return
        logger.info(
            "asr task waiting for identical task task_id=%s model_id=%s "
            "worker_id=%s trace_id=%s request_id=%s",
            task.task_id,
            task.model_id,
            self._worker_id,
            task.trace_id,
            task.request_id,
        )

    async def _recognize_unless_reused(
        self,
        task: AsrTask,
        model: AsrModelConfig,
        row_slots: AsrRowSlots,
        audio_path: str,
        options: AsrRecognitionOptions,
    ) -> _BlockingOutcome:
        """Recognize, unless an identical task of the company completed while
        this one waited for its gate or a place (16.6): then take its result."""
        source = await self._reusable_source(task)
        if source is not None:
            return await self._reused_outcome(task, source, audio_path)
        return await self._recognize(task, model, row_slots, audio_path, options)

    async def _reusable_source(self, task: AsrTask) -> _ReuseSource | None:
        """The newest task of the same company and reuse key completed within
        ``ASR_TASK_REUSE_WINDOW_HOURS``.

        A failed lookup is logged and the task is recognized as usual.
        """
        if task.reuse_key is None:
            return None
        try:
            source = await self._repository.find_reusable(
                task.reuse_key,
                company_uuid=task.company_uuid,
                finished_after=_utc_now() - timedelta(hours=ASR_TASK_REUSE_WINDOW_HOURS),
            )
        except Exception as exc:  # reuse is a shortcut: never fail the task for it
            logger.warning(
                "asr task reuse lookup failed task_id=%s error_type=%s trace_id=%s request_id=%s",
                task.task_id,
                type(exc).__name__,
                task.trace_id,
                task.request_id,
            )
            return None
        if source is None or source.result is None:
            return None
        return _ReuseSource(task_id=source.task_id, result=source.result)

    async def _reused_outcome(
        self, task: AsrTask, source: _ReuseSource, audio_path: str
    ) -> _BlockingOutcome:
        """The source's result carrying this task's audio path; no upstream call."""
        logger.info(
            "asr task reused task_id=%s source_task_id=%s model_id=%s trace_id=%s request_id=%s",
            task.task_id,
            source.task_id,
            task.model_id,
            task.trace_id,
            task.request_id,
        )
        return _BlockingOutcome(
            result=replace(source.result, audio_path=audio_path),
            cause=None,
            audio_seconds=await self._audio_seconds(audio_path),
            reused_from_task_id=source.task_id,
        )

    async def _run_and_log(
        self,
        task: AsrTask,
        model: AsrModelConfig,
        start: Callable[[], Awaitable[bool]],
        produce: Callable[[], Awaitable[_BlockingOutcome]],
    ) -> None:
        """Start only a still-``waiting`` task of this worker, then ``produce`` its
        outcome (recognition or a reused result), write it and log the timing
        once.

        Everything before the start, waiting for a place in all processes
        included, counts as queued time; a task that was not started logs no
        processing time.
        """
        try:
            claimed = await start()
        except Exception as exc:  # row stays ``waiting``; reclaimed once the lease lapses
            _log_unstarted(task, AsrTaskStatusEnum.FAILED, exc)
            return
        if not claimed:  # cancelled or reclaimed meanwhile
            _log_unstarted(task, await self._unclaimed_status(task), None)
            return
        queued_seconds = _seconds_since(task.created_at)
        started = time.perf_counter()
        blocking = await produce()
        status = await self._finish(task, model, blocking)
        _log_finished(
            task,
            status,
            blocking.cause,
            queued_seconds=queued_seconds,
            process_seconds=time.perf_counter() - started,
            audio_seconds=blocking.audio_seconds,
        )

    async def _unclaimed_status(self, task: AsrTask) -> AsrTaskStatusEnum:
        """Status of a task this worker could not start, read back for its log line.

        ``cancelled`` after a cancel, ``failed`` after a lease reclaim; a row that
        cannot be read (or is gone) counts as ``failed``.
        """
        try:
            current = await self._repository.get_visible(
                task.task_id, company_uuid=task.company_uuid, visible_after=_visible_after()
            )
        except Exception as exc:
            logger.warning(
                "asr task status read failed task_id=%s error_type=%s trace_id=%s request_id=%s",
                task.task_id,
                type(exc).__name__,
                task.trace_id,
                task.request_id,
            )
            return AsrTaskStatusEnum.FAILED
        return AsrTaskStatusEnum.FAILED if current is None else current.status

    async def _recognize(
        self,
        task: AsrTask,
        model: AsrModelConfig,
        row_slots: AsrRowSlots,
        audio_path: str,
        options: AsrRecognitionOptions,
    ) -> _BlockingOutcome:
        """Pick the task company's current rows and the adapter (SQL, on the loop),
        recognize with failover, then read the audio length in a thread.

        Rows deactivated (or the company removed from the allow-list) after
        submit fail the task with the selector's fixed message; it is never
        moved to another model.
        """
        try:
            plan = _UpstreamPlan(
                adapter=self._adapter_router.route(model.provider),
                rows=tuple(
                    await self._credential_selector.select(model, company_uuid=task.company_uuid)
                ),
            )
        except Exception as exc:  # never let a task hang
            return _BlockingOutcome(result=None, cause=exc, audio_seconds=None)
        result: AsrTaskResult | None = None
        error: Exception | None = None
        try:
            result = await self._recognize_with_failover(
                task, model, row_slots, plan, audio_path, options
            )
        except Exception as exc:  # never let a task hang
            error = exc
        return _BlockingOutcome(
            result=result, cause=error, audio_seconds=await self._audio_seconds(audio_path)
        )

    async def _recognize_with_failover(
        self,
        task: AsrTask,
        model: AsrModelConfig,
        row_slots: AsrRowSlots,
        plan: _UpstreamPlan,
        audio_path: str,
        options: AsrRecognitionOptions,
    ) -> AsrTaskResult:
        """Take untried rows in order as their slots free up; only a
        retryable failure moves on to the next one.

        :raises RetryableProviderException: the last one, when every row failed.
        """
        tried: set[str] = set()
        last_error: RetryableProviderException | None = None
        while untried := [row for row in plan.rows if row.key_id not in tried]:
            row = await row_slots.acquire(untried)
            tried.add(row.key_id)
            try:
                return await self._call_row(task, model, plan.adapter, row, audio_path, options)
            except RetryableProviderException as exc:
                last_error = exc
                _log_attempt_failed(task, row, exc)
            finally:
                row_slots.release(row.key_id)
        if last_error is None:  # the selector never returns an empty list
            raise ConfigurationException(
                ASR_MODEL_NOT_CONFIGURED_MESSAGE.format(model_id=model.model_id)
            )
        raise last_error

    async def _call_row(
        self,
        task: AsrTask,
        model: AsrModelConfig,
        adapter: BaseAsrAdapter,
        row: AsrUpstreamRow,
        audio_path: str,
        options: AsrRecognitionOptions,
    ) -> AsrTaskResult:
        """Call one row with its own timeout, holding its slot throughout.

        A transient failure is retried on this row ``ASR_SAME_ROW_ATTEMPTS``
        times in total; the last attempt's failure propagates.
        """
        call = functools.partial(
            adapter.recognize,
            task_type=task.task_type,
            audio_path=audio_path,
            options=options,
            model=replace(model, timeout_seconds=row.timeout_seconds),
            credential=row.credential,
        )
        for attempt in range(1, ASR_SAME_ROW_ATTEMPTS):
            try:
                return await self._in_thread(call)
            except AsrUpstreamTransientException as exc:
                delay_seconds = ASR_SAME_ROW_RETRY_BACKOFF_SECONDS[attempt - 1]
                _log_same_row_retry(task, row, exc, attempt=attempt, delay_seconds=delay_seconds)
            await asyncio.sleep(delay_seconds)
        return await self._in_thread(call)

    async def _audio_seconds(self, audio_path: str) -> float | None:
        """Audio length for the timing log and ``audio_seconds``; ``None`` if unreadable."""
        try:
            return await self._in_thread(
                functools.partial(self._audio_storage.duration_seconds, audio_path)
            )
        except Exception:  # e.g. the pool is already shut down: never fail the task for it
            return None

    async def _in_thread(self, func: Callable[[], _T]) -> _T:
        """Run one blocking call in the ASR thread pool, with the caller's context vars."""
        context = contextvars.copy_context()
        return await asyncio.get_running_loop().run_in_executor(self._executor, context.run, func)

    async def _finish(
        self, task: AsrTask, model: AsrModelConfig, blocking: _BlockingOutcome
    ) -> AsrTaskStatusEnum:
        """Persist the terminal outcome; return the status it carries, for the log.

        A completed outcome carries its usage and list price, priced once
        before the first write attempt (migration 117).
        A ``False`` from the repository means the task was reclaimed (or marked
        interrupted by shutdown) meanwhile: the result is dropped with a warning
        and the stored ``failed`` state wins, without usage.
        """
        outcome = _outcome_of(blocking)
        if outcome.status is AsrTaskStatusEnum.COMPLETED:
            outcome = replace(outcome, usage=await self._usage_of(task, model, blocking))
        written = await self._write_outcome(task, outcome)
        if written and outcome.usage is not None:
            _log_usage(task, outcome.usage)
        if written is False:
            logger.warning(
                "asr task result discarded, task no longer processing task_id=%s "
                "worker_id=%s trace_id=%s request_id=%s",
                task.task_id,
                self._worker_id,
                task.trace_id,
                task.request_id,
            )
        return outcome.status

    async def _usage_of(
        self, task: AsrTask, model: AsrModelConfig, blocking: _BlockingOutcome
    ) -> AsrTaskUsage:
        """Billable seconds (the gateway's reading of the saved audio) and price."""
        seconds = blocking.audio_seconds
        source = None if seconds is None else ASR_AUDIO_SECONDS_SOURCE_GATEWAY_PROBE
        return AsrTaskUsage(
            audio_seconds=seconds,
            audio_seconds_source=source,
            provider_model=model.provider_model,
            pricing=await self._price(task, model, seconds),
            reused_from_task_id=blocking.reused_from_task_id,
        )

    async def _price(
        self, task: AsrTask, model: AsrModelConfig, seconds: float | None
    ) -> AsrTaskPricing:
        """List price from the pricer; a failed lookup never fails the task."""
        if self._pricer is None:
            return unpriced_asr_pricing(AsrUnpricedReasonEnum.PRICING_DISABLED)
        try:
            return await self._pricer.price(
                provider=model.provider.value,
                provider_model=model.provider_model,
                audio_seconds=seconds,
            )
        except Exception as exc:  # pricing is bookkeeping: keep the result
            logger.warning(
                "asr task pricing failed task_id=%s model_id=%s error_type=%s trace_id=%s "
                "request_id=%s",
                task.task_id,
                task.model_id,
                type(exc).__name__,
                task.trace_id,
                task.request_id,
            )
            return unpriced_asr_pricing(AsrUnpricedReasonEnum.PRICING_LOOKUP_FAILED)

    async def _write_outcome(self, task: AsrTask, outcome: AsrTaskOutcome) -> bool | None:
        """Try the terminal write up to ``ASR_TASK_FINISH_WRITE_ATTEMPTS`` times.

        :return: the repository answer, or ``None`` when every attempt raised
            (the lease then lapses and the task is reclaimed as failed).
        """
        error_type = ""
        for attempt in range(1, ASR_TASK_FINISH_WRITE_ATTEMPTS + 1):
            try:
                return await self._repository.finish_if_processing(
                    task.task_id, worker_id=self._worker_id, outcome=outcome, now=_utc_now()
                )
            except Exception as exc:  # error text may embed the result: log the type only
                error_type = type(exc).__name__
            if attempt < ASR_TASK_FINISH_WRITE_ATTEMPTS:
                await asyncio.sleep(ASR_TASK_FINISH_WRITE_BACKOFF_SECONDS[attempt - 1])
        logger.error(
            "asr task result write failed attempts=%d error_type=%s task_id=%s "
            "trace_id=%s request_id=%s",
            ASR_TASK_FINISH_WRITE_ATTEMPTS,
            error_type,
            task.task_id,
            task.trace_id,
            task.request_id,
        )
        return None

    async def _maintenance_loop(self) -> None:
        """Every interval: renew own leases, reclaim expired ones, then
        remove stale audio files."""
        while True:
            await asyncio.sleep(ASR_TASK_MAINTENANCE_INTERVAL_SECONDS)
            await self._maintain_once()

    async def _maintain_once(self) -> None:
        for step in (self._renew_leases, self._reclaim_expired, self._sweep_stale_audio):
            try:
                await step()
            except Exception as exc:  # one failed step never stops the others or the loop
                logger.warning(
                    "asr maintenance step=%s failed worker_id=%s error_type=%s error=%s",
                    step.__name__,
                    self._worker_id,
                    type(exc).__name__,
                    _short_diagnostic(exc),
                )

    async def _renew_leases(self) -> None:
        """Renew the leases of this process's tasks, then stop the queued ones
        whose row is no longer active (R24).

        A failed chunk raises before anything is stopped, so a left-out id
        always means the row really finished.
        """
        task_ids = list(self._inflight)
        if not task_ids:
            return
        renewed = await self._renew_in_chunks(task_ids)
        await self._stop_finished_queued(task_ids, renewed)

    async def _renew_in_chunks(self, task_ids: list[str]) -> set[str]:
        """Renew the leases of ``task_ids``; return the ids whose row is still
        an active task of this worker. Any failed chunk raises."""
        lease_expires_at = _lease_until()
        size = ASR_TASK_LEASE_RENEW_CHUNK_SIZE
        renewed: set[str] = set()
        for start in range(0, len(task_ids), size):
            renewed |= await self._repository.renew_leases(
                task_ids[start : start + size],
                worker_id=self._worker_id,
                lease_expires_at=lease_expires_at,
            )
        return renewed

    async def _queue_check_loop(self) -> None:
        """Every ``ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS``: stop the queued
        coroutines whose row finished elsewhere (R24, revised 2026-11-10)."""
        while True:
            await asyncio.sleep(ASR_TASK_QUEUE_CHECK_INTERVAL_SECONDS)
            try:
                await self._check_queued()
            except Exception as exc:  # never stops the loop
                # DEBUG only: once a second would flood the log while the
                # database is down; the maintenance renew step logs that at
                # WARNING every pass, and stops these coroutines once it is back.
                logger.debug(
                    "asr queue check failed worker_id=%s error_type=%s error=%s",
                    self._worker_id,
                    type(exc).__name__,
                    _short_diagnostic(exc),
                )

    async def _check_queued(self) -> None:
        """Renew the leases of the tasks waiting for a gate in this process and
        stop those whose row was cancelled through another process or reclaimed.

        No query while nothing is queued (a process only running tasks or idle
        never touches the database here). A failed renew raises before anything
        is stopped, like the maintenance renew step.
        """
        task_ids = list(self._queue_places)
        if not task_ids:
            return
        renewed = await self._renew_in_chunks(task_ids)
        await self._stop_finished_queued(task_ids, renewed)

    async def _stop_finished_queued(self, task_ids: list[str], renewed: set[str]) -> None:
        """Stop queued coroutines whose row was cancelled through another process
        or reclaimed; they would hold their queue place and audio until the
        model's gate opens. Running tasks are left to finish (their write is
        discarded).
        """
        loop = asyncio.get_running_loop()
        for task_id in task_ids:
            task = self._queue_places.get(task_id)
            if task_id in renewed or task is None:
                continue
            status = await self._unclaimed_status(task)
            # One loop turn later, like ``cancel_task``.
            loop.call_soon(self._stop_queued_runner, task, status)

    async def _reclaim_expired(self) -> None:
        reclaimed = await self._repository.fail_expired_leases(
            now=_utc_now(),
            error_code=ErrorCodeEnum.ASR_TASK_INTERRUPTED.value,
            error=ASR_TASK_INTERRUPTED_ERROR,
        )
        for task in reclaimed:
            logger.warning(
                "asr task lease expired, marked failed task_id=%s reclaimed_by=%s "
                "trace_id=%s request_id=%s",
                task.task_id,
                self._worker_id,
                task.trace_id,
                task.request_id,
            )

    async def _sweep_stale_audio(self) -> None:
        """Delete audio files left behind (crash, interrupted submit); in a thread."""
        removed = await asyncio.to_thread(
            self._audio_storage.sweep_stale,
            max_age_seconds=ASR_STALE_AUDIO_MAX_AGE_SECONDS,
            keep=tuple(self._audio_paths.values()),
        )
        if removed:
            logger.info("asr stale audio removed count=%d worker_id=%s", removed, self._worker_id)

    async def _fail_owned_active(self) -> None:
        """Shutdown step 2: store "interrupted" before the coroutines are cancelled."""
        try:
            failed = await self._repository.fail_owned_active(
                worker_id=self._worker_id,
                now=_utc_now(),
                error_code=ErrorCodeEnum.ASR_TASK_INTERRUPTED.value,
                error=ASR_TASK_INTERRUPTED_ERROR,
            )
        except Exception as exc:  # leases lapse and another process reclaims them
            logger.error(
                "asr shutdown could not mark tasks interrupted worker_id=%s inflight=%d "
                "error_type=%s error=%s",
                self._worker_id,
                len(self._inflight),
                type(exc).__name__,
                _short_diagnostic(exc),
            )
            return
        for task in failed:
            logger.warning(
                "asr task interrupted by shutdown task_id=%s worker_id=%s trace_id=%s "
                "request_id=%s",
                task.task_id,
                self._worker_id,
                task.trace_id,
                task.request_id,
            )

    async def _stop_maintenance(self) -> None:
        loops = [loop for loop in (self._maintenance, self._queue_check) if loop is not None]
        self._maintenance = self._queue_check = None
        if not loops:
            return
        for loop in loops:
            loop.cancel()
        await asyncio.wait(loops)


__all__ = ["AsrTaskApplicationService"]
