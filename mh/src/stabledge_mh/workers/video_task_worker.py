"""Asynchronous video-task submit worker.

Consumes queued video tasks, submits them to the provider through the
Video adapter boundary, and leaves provider polling to
``video_task_poll_worker``.
"""

from __future__ import annotations

import asyncio
import logging
import signal

from stabledge_mh.config.constants import VIDEO_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.video_task_state_conflict_exception import (
    VideoTaskStateConflictException,
)
from stabledge_mh.infra.job_queue import (
    VideoTaskCancelStore,
    VideoTaskLock,
    VideoTaskQueue,
    VideoTaskQueueMessage,
    VideoTaskStatusStore,
)
from stabledge_mh.repo.video_generation_task_repository import VideoGenerationTaskRepository
from stabledge_mh.workers import video_task_worker_shared as shared
from stabledge_mh.workers.video_task_worker_execution import VideoTaskWorkerExecution
from stabledge_mh.workers.video_task_worker_shared import (
    VideoTaskWorkerSettings,
    WorkerOutcome,
)

logger = logging.getLogger(VIDEO_GENERATION_LOGGER)


class VideoTaskWorker:
    """Long-running worker for queued video task submissions."""

    def __init__(
        self,
        *,
        task_repository: VideoGenerationTaskRepository,
        task_queue: VideoTaskQueue,
        status_store: VideoTaskStatusStore,
        cancel_store: VideoTaskCancelStore,
        task_lock: VideoTaskLock,
        execution: VideoTaskWorkerExecution,
        settings: VideoTaskWorkerSettings,
        consumer_name: str | None = None,
    ) -> None:
        self._task_repository = task_repository
        self._task_queue = task_queue
        self._status_store = status_store
        self._cancel_store = cancel_store
        self._task_lock = task_lock
        self._execution = execution
        self._settings = settings
        self._consumer_name = consumer_name or shared.default_consumer_name()
        self._stop_event = asyncio.Event()

    @property
    def consumer_name(self) -> str:
        return self._consumer_name

    def request_stop(self) -> None:
        """Ask the loop to exit after the current batch boundary."""

        self._stop_event.set()

    async def run(self) -> None:
        """Run the queue-consumer loop until stopped."""

        await self._task_queue.ensure_consumer_group()
        semaphore = asyncio.Semaphore(max(1, self._settings.worker_concurrency))

        logger.info(
            "video_task_worker started consumer=%s concurrency=%d",
            self._consumer_name,
            self._settings.worker_concurrency,
        )
        try:
            while not self._stop_event.is_set():
                reclaimed = await self._task_queue.reclaim(
                    consumer_name=self._consumer_name,
                    min_idle_ms=self._settings.reclaim_min_idle_ms,
                    batch=self._settings.reclaim_batch,
                )
                fresh = await self._task_queue.consume(
                    consumer_name=self._consumer_name,
                    block_ms=self._settings.poll_block_ms,
                    max_messages=self._settings.worker_concurrency,
                )
                messages = [*reclaimed, *fresh]
                if not messages:
                    continue
                await asyncio.gather(
                    *(self._dispatch_message(message=msg, semaphore=semaphore) for msg in messages),
                    return_exceptions=True,
                )
        finally:
            logger.info("video_task_worker stopped consumer=%s", self._consumer_name)

    async def _dispatch_message(
        self,
        *,
        message: VideoTaskQueueMessage,
        semaphore: asyncio.Semaphore,
    ) -> WorkerOutcome:
        async with semaphore:
            try:
                return await self.process_one_message(message)
            except Exception as exc:  # noqa: BLE001
                logger.exception(
                    "video_task_worker unhandled exception task_id=%s message_id=%s error=%s",
                    message.task_id,
                    message.message_id,
                    exc,
                )
                return WorkerOutcome(
                    handled=False,
                    status=None,
                    error_code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                    duration_ms=0,
                )

    async def process_one_message(
        self,
        message: VideoTaskQueueMessage,
    ) -> WorkerOutcome:
        """Process exactly one claimed queue message."""

        start_ms = shared.now_ms()
        async with self._task_lock.guard(
            task_id=message.task_id,
            ttl_seconds=self._settings.lock_ttl_seconds,
        ) as lock_handle:
            if not lock_handle.acquired:
                logger.info(
                    "video_task_worker skip locked task_id=%s message_id=%s",
                    message.task_id,
                    message.message_id,
                )
                return WorkerOutcome(
                    handled=False,
                    status=None,
                    error_code=None,
                    duration_ms=shared.now_ms() - start_ms,
                )

            task = await self._task_repository.get_by_task_id(message.task_id)
            if task is None:
                logger.warning(
                    "video_task_worker dropped missing row task_id=%s message_id=%s",
                    message.task_id,
                    message.message_id,
                )
                await self._ack_safely(message=message)
                return WorkerOutcome(
                    handled=True,
                    status=None,
                    error_code=ErrorCodeEnum.VALIDATION_ERROR.value,
                    duration_ms=shared.now_ms() - start_ms,
                )

            if task.status.is_terminal() or task.provider_task_id:
                await self._ack_safely(message=message)
                return WorkerOutcome(
                    handled=True,
                    status=task.status,
                    error_code=task.error_code,
                    duration_ms=shared.now_ms() - start_ms,
                )

            if await self._cancel_store.is_canceled(task_id=task.task_id):
                outcome = await self._execution.finalize_canceled(task=task)
                await self._ack_safely(message=message)
                return _with_duration(outcome, start_ms)

            capacity_lease = await self._execution.acquire_submit_capacity(task=task)
            try:
                now_ms = shared.now_ms()
                try:
                    submitting_task = await self._task_repository.mark_submitting(
                        task_id=task.task_id,
                        attempt_count=task.attempt_count + 1,
                        started_at_ms=now_ms,
                        now_ms=now_ms,
                        # A reclaimed Redis message can point at a row that a
                        # crashed worker already moved to SUBMITTING before it
                        # persisted provider_task_id / acked the message. That
                        # state is safe to retry because rows with a
                        # provider_task_id are acknowledged above.
                        expected_statuses=(
                            VideoTaskStatusEnum.QUEUED,
                            VideoTaskStatusEnum.SUBMITTING,
                        ),
                    )
                except VideoTaskStateConflictException as conflict:
                    await self._execution.release_submit_capacity(capacity_lease)
                    logger.info(
                        "video_task_worker skip state-conflict task_id=%s message_id=%s actual=%s",
                        message.task_id,
                        message.message_id,
                        conflict.current_status,
                    )
                    await self._ack_safely(message=message)
                    return WorkerOutcome(
                        handled=True,
                        status=(
                            VideoTaskStatusEnum(conflict.current_status)
                            if conflict.current_status
                            else None
                        ),
                        error_code=None,
                        duration_ms=shared.now_ms() - start_ms,
                    )

                await self._execution.safe_set_status(
                    task_id=submitting_task.task_id,
                    status=submitting_task.status,
                    updated_at_ms=submitting_task.gmt_modified_ms,
                    attempt_count=submitting_task.attempt_count,
                )

                if await self._cancel_store.is_canceled(task_id=submitting_task.task_id):
                    outcome = await self._execution.finalize_canceled(task=submitting_task)
                else:
                    outcome = await self._execution.submit_provider_task(task=submitting_task)
                if outcome.status is not VideoTaskStatusEnum.SUBMITTED:
                    await self._execution.release_submit_capacity(capacity_lease)
                await self._ack_safely(message=message)
                return _with_duration(outcome, start_ms)
            except Exception:
                await self._execution.release_submit_capacity(capacity_lease)
                raise

    async def _ack_safely(self, *, message: VideoTaskQueueMessage) -> None:
        try:
            await self._task_queue.acknowledge(message_id=message.message_id)
        except Exception:  # noqa: BLE001
            logger.warning(
                "video_task_worker ack-failed task_id=%s message_id=%s",
                message.task_id,
                message.message_id,
                exc_info=True,
            )


def _with_duration(outcome: WorkerOutcome, start_ms: int) -> WorkerOutcome:
    return WorkerOutcome(
        handled=outcome.handled,
        status=outcome.status,
        error_code=outcome.error_code,
        duration_ms=shared.now_ms() - start_ms,
    )


async def _async_main() -> None:
    from stabledge_mh.api.dependencies.video_runtime import (  # me-pack: server-only
        build_video_task_runtime,
    )
    from stabledge_mh.infra.logging.logger import get_logger

    _ = get_logger(VIDEO_GENERATION_LOGGER)
    runtime = build_video_task_runtime()
    execution = VideoTaskWorkerExecution(
        settings=runtime.worker_settings,
        logger=logger,
        task_repository=runtime.task_repository,
        status_store=runtime.status_store,
        cancel_store=runtime.cancel_store,
        capacity_store=runtime.capacity_store,
        model_registry=runtime.model_registry,
        api_key_selector=runtime.api_key_selector,
        provider_adapter_router=runtime.provider_adapter_router,
        video_usage_billing_repository=runtime.usage_billing_repository,
    )
    worker = VideoTaskWorker(
        task_repository=runtime.task_repository,
        task_queue=runtime.task_queue,
        status_store=runtime.status_store,
        cancel_store=runtime.cancel_store,
        task_lock=runtime.task_lock,
        execution=execution,
        settings=runtime.worker_settings,
    )
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, worker.request_stop)
        except NotImplementedError:
            pass
    await worker.run()


def main() -> None:
    """Synchronous wrapper used by ``python -m`` invocations."""

    asyncio.run(_async_main())


__all__ = ["VideoTaskWorker", "main"]


if __name__ == "__main__":
    main()
