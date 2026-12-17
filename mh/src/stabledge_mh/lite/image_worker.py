"""In-process image task worker of the Me core (alignment draft §11.4 seven).

The server runs :class:`ImageJobWorker` as its own process on Redis Streams.
The core keeps the same per-message state machine
(:meth:`ImageJobWorker.process_one_message`: lock, cancel check,
``mark_running``, provider call, retries, terminal write) and replaces only
the transport:

* :class:`~app.lite.task_queues.LiteImageJobQueue` is the in-memory queue
  that also wakes a waiting consumer, so an idle core does not spin;
* :class:`LiteImageWorker` pulls messages and runs each one as its own task
  behind a per-model semaphore (``max_concurrency`` of the model), so a slow
  model never holds back another.

No task survives a restart: :meth:`LiteImageWorker.start` first fails every
unfinished row (``TASK_INTERRUPTED``). Stopping cancels the running calls;
their rows are swept the same way on the next start.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Awaitable, Callable

from stabledge_mh.api.dependencies.image_job_runtime_model import ImageJobRuntime
from stabledge_mh.config.constants import IMAGE_JOB_WORKER_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum, is_terminal
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob
from stabledge_mh.infra.job_queue import ImageJobQueueMessage
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.image_tasks import LiteImageTaskRepository
from stabledge_mh.lite.task_queues import LiteImageJobQueue, ModelGate
from stabledge_mh.workers.image_job_worker import ImageJobWorker
from stabledge_mh.workers.image_job_worker_shared import now_ms

logger = get_logger(IMAGE_JOB_WORKER_LOGGER)

LITE_IMAGE_CONSUMER_NAME = "me-core"
_POLL_BLOCK_MS = 1000
_PULL_BATCH = 16
_UNHANDLED_ERROR_MESSAGE = "the core failed while running this task"


class LiteImageWorker:
    def __init__(
        self,
        *,
        runtime: ImageJobRuntime,
        queue: LiteImageJobQueue,
        repository: LiteImageTaskRepository,
        concurrency_for: Callable[[str], int],
        on_failed: Callable[[ImageGenerationJob], Awaitable[None]] | None = None,
    ) -> None:
        """``on_failed`` runs once for each task this worker leaves ``failed`` (usage row)."""
        self._queue = queue
        self._on_failed = on_failed
        self._repository = repository
        self._gate = ModelGate(concurrency_for)
        self._worker = ImageJobWorker(runtime=runtime, consumer_name=LITE_IMAGE_CONSUMER_NAME)
        self._stopping = asyncio.Event()
        self._loop_task: asyncio.Task[None] | None = None
        self._in_flight: set[asyncio.Task[None]] = set()

    @property
    def in_flight(self) -> int:
        return len(self._in_flight)

    async def start(self) -> int:
        """Sweep unfinished rows, then start pulling. Returns the number of swept rows."""
        swept = await self._repository.fail_unfinished(now_ms=now_ms())
        if swept:
            logger.warning("lite image worker marked %d unfinished task(s) interrupted", swept)
        self._loop_task = asyncio.create_task(self._loop(), name="lite-image-worker")
        return swept

    async def stop(self) -> None:
        self._stopping.set()
        tasks = [task for task in (self._loop_task, *self._in_flight) if task is not None]
        for task in tasks:
            task.cancel()
        for task in tasks:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        self._loop_task = None

    async def _loop(self) -> None:
        while not self._stopping.is_set():
            messages = await self._queue.consume(
                consumer_name=LITE_IMAGE_CONSUMER_NAME,
                block_ms=_POLL_BLOCK_MS,
                max_messages=_PULL_BATCH,
            )
            for message in messages:
                task = asyncio.create_task(self._run(message), name=f"image-task-{message.job_id}")
                self._in_flight.add(task)
                task.add_done_callback(self._in_flight.discard)

    async def _run(self, message: ImageJobQueueMessage) -> None:
        job = await self._repository.get_by_job_id(message.job_id)
        model_id = job.model_id if job is not None else ""
        was_failed = job is not None and job.status == ImageJobStatusEnum.FAILED
        async with self._gate.semaphore(model_id):
            try:
                outcome = await self._worker.process_one_message(message)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the row must still reach a terminal state
                logger.exception("lite image worker failed job_id=%s", message.job_id)
                await self._fail_unfinished(message.job_id)
                await self._queue.acknowledge(message_id=message.message_id)
                await self._report_failure(message.job_id, was_failed)
                return
        if not outcome.handled:
            # Nothing else will pick it up in this process (single consumer).
            await self._queue.acknowledge(message_id=message.message_id)
        await self._report_failure(message.job_id, was_failed)

    async def _report_failure(self, job_id: str, was_failed: bool) -> None:
        if self._on_failed is None or was_failed:
            return
        job = await self._repository.get_by_job_id(job_id)
        if job is None or job.status != ImageJobStatusEnum.FAILED:
            return
        try:
            await self._on_failed(job)
        except Exception:  # noqa: BLE001 - reporting never changes the task
            logger.exception("lite image worker failure hook failed job_id=%s", job_id)

    async def _fail_unfinished(self, job_id: str) -> None:
        job = await self._repository.get_by_job_id(job_id)
        if job is None or is_terminal(job.status):
            return
        stamp = now_ms()
        try:
            await self._repository.mark_failed(
                job_id=job_id,
                error_code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                error_message=_UNHANDLED_ERROR_MESSAGE,
                http_status_code=None,
                finished_at_ms=stamp,
                now_ms=stamp,
            )
        except Exception:  # noqa: BLE001
            logger.exception("lite image worker could not fail job_id=%s", job_id)


__all__ = ["LITE_IMAGE_CONSUMER_NAME", "LiteImageWorker"]
