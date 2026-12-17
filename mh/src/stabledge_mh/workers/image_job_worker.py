"""Asynchronous image-task worker.

Consumes Redis Streams submissions, executes provider calls through
``ImageGenerationApplicationService``, and persists terminal state
back into PG + hot Redis status.
"""

from __future__ import annotations

import asyncio
import logging
import signal

from stabledge_mh.api.dependencies.image_job_runtime_model import ImageJobRuntime
from stabledge_mh.application.services.image_generation_service import (
    ImageGenerationApplicationService,
)
from stabledge_mh.config.constants import IMAGE_JOB_WORKER_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.image_job_status_enum import (
    ImageJobStatusEnum,
    is_terminal,
)
from stabledge_mh.domain.exceptions.image_job_state_conflict_exception import (
    ImageJobStateConflictException,
)
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob
from stabledge_mh.infra.job_queue import (
    ImageJobCancelStore,
    ImageJobLock,
    ImageJobQueue,
    ImageJobQueueMessage,
    ImageJobStatusStore,
)
from stabledge_mh.repo.image_generation_job_repository import (
    ImageGenerationJobRepository,
)
from stabledge_mh.workers.image_job_timeout_budget import check_image_job_timeout_budget
from stabledge_mh.workers.image_job_worker_execution import ImageJobWorkerExecution
from stabledge_mh.workers.image_job_worker_shared import (
    WorkerOutcome as _WorkerOutcome,
)
from stabledge_mh.workers.image_job_worker_shared import (
    default_consumer_name as _default_consumer_name,
)
from stabledge_mh.workers.image_job_worker_shared import (
    now_ms as _now_ms,
)

logger = logging.getLogger(IMAGE_JOB_WORKER_LOGGER)
_RETRYABLE_WORKER_ERROR_CODES: frozenset[str] = frozenset(
    {
        ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
        ErrorCodeEnum.PROVIDER_RATE_LIMITED.value,
        ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE.value,
        ErrorCodeEnum.IMAGE_OSS_PERSIST_FAILED.value,
    }
)


class ImageJobWorker:
    """Long-running worker for the async image job surface.

    The worker is a class rather than a single function so tests
    can drive ``process_one_message`` deterministically without
    spinning up the polling loop.
    """

    def __init__(
        self,
        *,
        runtime: ImageJobRuntime,
        consumer_name: str | None = None,
    ) -> None:
        self._settings = runtime.settings
        self._job_repository: ImageGenerationJobRepository = runtime.job_repository
        self._job_queue: ImageJobQueue = runtime.job_queue
        self._status_store: ImageJobStatusStore = runtime.status_store
        self._cancel_store: ImageJobCancelStore = runtime.cancel_store
        self._job_lock: ImageJobLock = runtime.job_lock
        self._image_generation_service: ImageGenerationApplicationService = (
            runtime.image_generation_service
        )
        self._consumer_name = consumer_name or _default_consumer_name()
        self._stop_event = asyncio.Event()
        self._execution = ImageJobWorkerExecution(
            settings=self._settings,
            logger=logger,
            job_repository=self._job_repository,
            status_store=self._status_store,
            cancel_store=self._cancel_store,
            image_generation_service=self._image_generation_service,
        )

    @property
    def consumer_name(self) -> str:
        return self._consumer_name

    def request_stop(self) -> None:
        """Ask the worker loop to exit at the next polling boundary."""
        self._stop_event.set()

    # ------------------------------------------------------------------
    # Boot-time reconciliation
    # ------------------------------------------------------------------
    async def reconcile_stale_running(self) -> int:
        """Mark stale ``running`` rows as failed at boot.

        A row stays ``running`` only while a worker actively holds
        the lock. After ``IMAGE_JOB_LOCK_TTL_SECONDS`` the lock has
        certainly expired, so any row with ``started_at_ms`` older
        than that threshold has been orphaned by a crash. We fail
        it instead of re-queueing to keep the contract simple:
        callers know that one row never sees two concurrent
        provider calls, and they can resubmit if they wish.
        """
        threshold_ms = _now_ms() - self._settings.image_job_lock_ttl_seconds * 1000
        stale = await self._job_repository.find_stale_running(
            older_than_ms=threshold_ms,
        )
        for job in stale:
            now_ms = _now_ms()
            updated = await self._job_repository.mark_failed(
                job_id=job.job_id,
                error_code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                error_message=(
                    "worker terminated before reaching a terminal state; "
                    "row reconciled at worker boot"
                ),
                http_status_code=None,
                finished_at_ms=now_ms,
                now_ms=now_ms,
            )
            await self._execution.safe_set_status(
                job_id=updated.job_id,
                status=updated.status,
                updated_at_ms=updated.gmt_modified_ms,
                attempt_no=updated.attempt_no,
                error_code=updated.error_code,
            )
            logger.warning(
                "image_job reconciled stale running job_id=%s trace_id=%s started_at_ms=%s",
                updated.job_id,
                updated.trace_id,
                updated.started_at_ms,
            )
        return len(stale)

    # ------------------------------------------------------------------
    # Main loop
    # ------------------------------------------------------------------
    async def run(self) -> None:
        """Block until ``request_stop`` is called.

        Each iteration:

        1. Waits for a free slot when ``IMAGE_JOB_WORKER_CONCURRENCY``
           messages are already in flight.
        2. Reclaims pending messages idle longer than
           ``IMAGE_JOB_RECLAIM_MIN_IDLE_MS``.
        3. Pulls fresh messages via ``XREADGROUP`` for the free slots.
        4. Dispatches each message as its own task, so one slow provider
           call never holds back messages queued behind it.
        """
        # 0.4.5: request timeout < worker timeout < lock TTL / reclaim
        # idle. Logged at ERROR (never fatal); see image_job_timeout_budget.
        check_image_job_timeout_budget(self._settings, logger=logger)
        await self._job_queue.ensure_consumer_group()
        await self.reconcile_stale_running()
        concurrency = max(1, self._settings.image_job_worker_concurrency)
        semaphore = asyncio.Semaphore(concurrency)
        in_flight: dict[asyncio.Task[_WorkerOutcome], str] = {}

        logger.info(
            "image_job_worker started consumer=%s stream=%s group=%s",
            self._consumer_name,
            self._settings.image_job_stream,
            self._settings.image_job_consumer_group,
        )
        try:
            while not self._stop_event.is_set():
                free_slots = concurrency - len(in_flight)
                if free_slots <= 0:
                    done, _ = await asyncio.wait(
                        in_flight.keys(), return_when=asyncio.FIRST_COMPLETED
                    )
                    for task in done:
                        in_flight.pop(task, None)
                    continue
                # XAUTOCLAIM also returns this consumer's own long-running
                # entries, which must not be dispatched a second time.
                busy_message_ids = set(in_flight.values())
                reclaimed = [
                    msg
                    for msg in await self._job_queue.reclaim(
                        consumer_name=self._consumer_name,
                        min_idle_ms=self._settings.image_job_reclaim_min_idle_ms,
                        batch=min(free_slots, self._settings.image_job_reclaim_batch),
                    )
                    if msg.message_id not in busy_message_ids
                ]
                fresh: list[ImageJobQueueMessage] = []
                if len(reclaimed) < free_slots:
                    fresh = await self._job_queue.consume(
                        consumer_name=self._consumer_name,
                        block_ms=self._settings.image_job_poll_block_ms,
                        max_messages=free_slots - len(reclaimed),
                    )
                messages = [*reclaimed, *fresh]
                for msg in messages:
                    task = asyncio.create_task(
                        self._dispatch_message(message=msg, semaphore=semaphore)
                    )
                    in_flight[task] = msg.message_id
                if not messages:
                    await asyncio.sleep(0)
                for task in [task for task in in_flight if task.done()]:
                    in_flight.pop(task, None)
            if in_flight:
                await asyncio.gather(*in_flight, return_exceptions=True)
        finally:
            logger.info(
                "image_job_worker stopped consumer=%s",
                self._consumer_name,
            )

    async def _dispatch_message(
        self,
        *,
        message: ImageJobQueueMessage,
        semaphore: asyncio.Semaphore,
    ) -> _WorkerOutcome:
        async with semaphore:
            try:
                return await self.process_one_message(message)
            except Exception as exc:  # noqa: BLE001
                logger.exception(
                    "image_job_worker unhandled exception job_id=%s message_id=%s error=%s",
                    message.job_id,
                    message.message_id,
                    exc,
                )
                # The message stays pending so a future reclaim re-tries
                # it; the row stays in whatever PG state we managed to
                # write (most often ``running`` if we crashed mid-update).
                return _WorkerOutcome(
                    handled=False,
                    status=None,
                    error_code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                    duration_ms=0,
                )

    # ------------------------------------------------------------------
    # Per-message processing (exposed for tests)
    # ------------------------------------------------------------------
    async def process_one_message(self, message: ImageJobQueueMessage) -> _WorkerOutcome:
        """Process exactly one claimed Streams message.

        Returns ``_WorkerOutcome`` so tests can assert on the
        terminal status without polling Redis / PG separately.

        Acknowledgement rule: the Streams message is acknowledged
        **only after** the PG row has reached a terminal status (or
        we observed a state that needs no further work). Any PG
        write failure -- or any code path that does not reach a
        terminal state -- leaves the message pending so the next
        ``XAUTOCLAIM`` cycle can hand it back to a healthy worker.
        Crashes inside this method propagate to
        :func:`_dispatch_message` which deliberately keeps the
        message pending.
        """
        start_ms = _now_ms()
        async with self._job_lock.guard(
            job_id=message.job_id,
            ttl_seconds=self._settings.image_job_lock_ttl_seconds,
        ) as lock_handle:
            if not lock_handle.acquired:
                logger.info(
                    "image_job_worker skip locked job_id=%s message_id=%s",
                    message.job_id,
                    message.message_id,
                )
                # Another worker is processing this job; release the
                # message back so the rightful owner finishes it. We
                # do NOT ack so XAUTOCLAIM later can recover it if the
                # holder crashes.
                return _WorkerOutcome(
                    handled=False,
                    status=None,
                    error_code=None,
                    duration_ms=_now_ms() - start_ms,
                )

            job = await self._job_repository.get_by_job_id(message.job_id)
            if job is None:
                logger.warning(
                    "image_job_worker dropped missing row job_id=%s message_id=%s",
                    message.job_id,
                    message.message_id,
                )
                await self._ack_safely(message=message)
                return _WorkerOutcome(
                    handled=True,
                    status=None,
                    error_code=ErrorCodeEnum.IMAGE_JOB_NOT_FOUND.value,
                    duration_ms=_now_ms() - start_ms,
                )

            if is_terminal(job.status):
                logger.info(
                    "image_job_worker skip terminal job_id=%s status=%s message_id=%s",
                    job.job_id,
                    job.status.value,
                    message.message_id,
                )
                await self._ack_safely(message=message)
                return _WorkerOutcome(
                    handled=True,
                    status=job.status,
                    error_code=job.error_code,
                    duration_ms=_now_ms() - start_ms,
                )

            if await self._cancel_store.is_canceled(job_id=job.job_id):
                # PG mark_canceled may raise on transient failure; we
                # intentionally let it propagate so the message stays
                # pending and reclaim retries the cancel write.
                await self._execution.finalize_canceled(job=job)
                await self._ack_safely(message=message)
                return _WorkerOutcome(
                    handled=True,
                    status=ImageJobStatusEnum.CANCELED,
                    error_code=None,
                    duration_ms=_now_ms() - start_ms,
                )

            now_ms = _now_ms()
            try:
                running_job = await self._job_repository.mark_running(
                    job_id=job.job_id,
                    attempt_no=job.attempt_no + 1,
                    started_at_ms=now_ms,
                    now_ms=now_ms,
                    provider=job.provider,
                    provider_model_name=job.provider_model_name,
                    expected_statuses=(ImageJobStatusEnum.QUEUED,),
                )
            except ImageJobStateConflictException as conflict:
                # A cancel API call won the race and flipped the row
                # to ``canceled`` between our get_by_job_id call and
                # the mark_running guard. The job is already
                # terminal; we ack the message and exit so the
                # provider call is never issued.
                logger.info(
                    "image_job_worker skip state-conflict job_id=%s message_id=%s actual=%s",
                    message.job_id,
                    message.message_id,
                    conflict.actual_status,
                )
                await self._ack_safely(message=message)
                return _WorkerOutcome(
                    handled=True,
                    status=(
                        ImageJobStatusEnum(conflict.actual_status)
                        if conflict.actual_status
                        else None
                    ),
                    error_code=None,
                    duration_ms=_now_ms() - start_ms,
                )

            await self._execution.safe_set_status(
                job_id=running_job.job_id,
                status=running_job.status,
                updated_at_ms=running_job.gmt_modified_ms,
                attempt_no=running_job.attempt_no,
            )

            outcome = await self._process_running_attempt(job=running_job)
            await self._ack_safely(message=message)
            return _WorkerOutcome(
                handled=True,
                status=outcome.status,
                error_code=outcome.error_code,
                duration_ms=_now_ms() - start_ms,
            )

    async def _process_running_attempt(
        self,
        *,
        job: ImageGenerationJob,
    ) -> _WorkerOutcome:
        current = job
        while True:
            outcome = await self._execution.execute_provider(job=current)
            if not self._should_retry_after_outcome(
                job=current,
                status=outcome.status,
                error_code=outcome.error_code,
            ):
                return outcome

            refreshed = await self._job_repository.get_by_job_id(current.job_id)
            if refreshed is None:
                logger.warning(
                    "image_job_worker retry-abort-missing-row job_id=%s",
                    current.job_id,
                )
                return outcome

            now_ms = _now_ms()
            try:
                current = await self._job_repository.mark_running(
                    job_id=refreshed.job_id,
                    attempt_no=refreshed.attempt_no + 1,
                    started_at_ms=now_ms,
                    now_ms=now_ms,
                    provider=refreshed.provider,
                    provider_model_name=refreshed.provider_model_name,
                    expected_statuses=(ImageJobStatusEnum.FAILED,),
                )
            except ImageJobStateConflictException:
                # Another actor converged the row while we were deciding
                # whether to retry. Treat as handled and let polling read
                # the latest terminal snapshot from PG.
                return outcome

            await self._execution.safe_set_status(
                job_id=current.job_id,
                status=current.status,
                updated_at_ms=current.gmt_modified_ms,
                attempt_no=current.attempt_no,
            )
            logger.warning(
                "image_job_worker retry-attempt job_id=%s attempt=%d/%d",
                current.job_id,
                current.attempt_no,
                max(1, current.max_attempts),
            )

    async def _ack_safely(self, *, message: ImageJobQueueMessage) -> None:
        """Acknowledge a message; log on Redis failure but never raise.

        The row's terminal state is already persisted in PG before
        we reach this point, so a failed ack is recoverable -- the
        worst case is the next ``XAUTOCLAIM`` cycle re-delivers a
        message whose row is already terminal, which the early
        ``is_terminal`` branch handles correctly.
        """
        try:
            await self._job_queue.acknowledge(message_id=message.message_id)
        except Exception:  # noqa: BLE001 - logged and swallowed
            logger.warning(
                "image_job_worker ack-failed job_id=%s message_id=%s",
                message.job_id,
                message.message_id,
                exc_info=True,
            )

    def _should_retry_after_outcome(
        self,
        *,
        job: ImageGenerationJob,
        status: ImageJobStatusEnum | None,
        error_code: str | None,
    ) -> bool:
        if status is not ImageJobStatusEnum.FAILED:
            return False
        if error_code not in _RETRYABLE_WORKER_ERROR_CODES:
            return False
        return job.attempt_no < max(1, job.max_attempts)


async def _async_main() -> None:
    """Entry point for ``python -m app.workers.image_job_worker``.

    Wires the shared composition root, registers signal handlers
    for graceful shutdown, and blocks until the loop exits.
    """
    # Server entry point only; an embedding host builds its own runtime.
    from stabledge_mh.api.dependencies.image_job_runtime import (  # me-pack: server-only
        build_image_job_runtime,
    )
    from stabledge_mh.config.settings import get_settings
    from stabledge_mh.infra.logging.logger import get_logger  # ensure handlers wired

    settings = get_settings()
    _ = get_logger(IMAGE_JOB_WORKER_LOGGER)
    runtime = build_image_job_runtime(settings=settings)
    worker = ImageJobWorker(runtime=runtime)
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, worker.request_stop)
        except NotImplementedError:
            # Windows event loops do not support add_signal_handler; the
            # worker is intended for POSIX deployments, so the fallback
            # is a no-op rather than raising at startup.
            pass
    await worker.run()


def main() -> None:
    """Synchronous wrapper used by ``python -m`` invocations."""
    asyncio.run(_async_main())


__all__ = [
    "ImageJobWorker",
    "main",
]


if __name__ == "__main__":
    main()
