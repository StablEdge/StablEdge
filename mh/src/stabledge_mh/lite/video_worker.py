"""In-process video task workers of the Me core (alignment draft §11.4 seven).

The server runs two processes: :class:`VideoTaskWorker` submits queued tasks
upstream, :class:`VideoTaskPollWorker` refreshes submitted ones. The core
keeps both per-task state machines and runs them as two loops of one object:

* submit loop: pulls :class:`~app.lite.task_queues.LiteVideoTaskQueue`
  messages, each as its own task behind the model's ``max_concurrency``;
* poll loop: :meth:`VideoTaskPollWorker.run_once` every
  ``poll_interval_seconds`` (no webhook in the core).

On start, unfinished rows that never reached the upstream are failed
(``TASK_INTERRUPTED``); rows with an upstream task id stay and the poll loop
picks them up again, so a restart neither loses nor re-pays an upstream job.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable

from stabledge_mh.config.constants import VIDEO_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.infra.job_queue import VideoTaskQueueMessage
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.task_queues import LiteVideoTaskQueue, ModelGate
from stabledge_mh.lite.video_tasks import LiteVideoTaskRepository
from stabledge_mh.workers.video_task_poll_worker import VideoTaskPollWorker
from stabledge_mh.workers.video_task_worker import VideoTaskWorker
from stabledge_mh.workers.video_task_worker_shared import now_ms

logger = get_logger(VIDEO_GENERATION_LOGGER)

LITE_VIDEO_CONSUMER_NAME = "me-core"
DEFAULT_VIDEO_POLL_INTERVAL_SECONDS = 10.0
_POLL_BLOCK_MS = 1000
_PULL_BATCH = 16
_UNHANDLED_ERROR_MESSAGE = "the core failed while submitting this task"


class LiteVideoWorker:
    def __init__(
        self,
        *,
        submitter: VideoTaskWorker,
        poller: VideoTaskPollWorker,
        queue: LiteVideoTaskQueue,
        repository: LiteVideoTaskRepository,
        concurrency_for: Callable[[str], int],
        poll_interval_seconds: float = DEFAULT_VIDEO_POLL_INTERVAL_SECONDS,
    ) -> None:
        self._submitter = submitter
        self._poller = poller
        self._queue = queue
        self._repository = repository
        self._gate = ModelGate(concurrency_for)
        self._poll_interval = max(0.01, float(poll_interval_seconds))
        self._stopping = asyncio.Event()
        self._loops: list[asyncio.Task[None]] = []
        self._in_flight: set[asyncio.Task[None]] = set()

    @property
    def in_flight(self) -> int:
        return len(self._in_flight)

    async def start(self) -> int:
        """Sweep never-submitted rows, then start both loops. Returns the swept count."""
        swept = await self._repository.fail_unsubmitted(now_ms=now_ms())
        if swept:
            logger.warning("lite video worker marked %d unsubmitted task(s) interrupted", swept)
        self._loops = [
            asyncio.create_task(self._submit_loop(), name="lite-video-submit"),
            asyncio.create_task(self._poll_loop(), name="lite-video-poll"),
        ]
        return swept

    async def stop(self) -> None:
        self._stopping.set()
        tasks = [*self._loops, *self._in_flight]
        for task in tasks:
            task.cancel()
        for task in tasks:
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        self._loops = []

    async def _submit_loop(self) -> None:
        while not self._stopping.is_set():
            messages = await self._queue.consume(
                consumer_name=LITE_VIDEO_CONSUMER_NAME,
                block_ms=_POLL_BLOCK_MS,
                max_messages=_PULL_BATCH,
            )
            for message in messages:
                task = asyncio.create_task(
                    self._submit(message), name=f"video-task-{message.task_id}"
                )
                self._in_flight.add(task)
                task.add_done_callback(self._in_flight.discard)

    async def _submit(self, message: VideoTaskQueueMessage) -> None:
        row = await self._repository.get_by_task_id(message.task_id)
        model_id = row.model_id if row is not None else ""
        async with self._gate.semaphore(model_id):
            try:
                outcome = await self._submitter.process_one_message(message)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - the row must still reach a terminal state
                logger.exception("lite video worker failed task_id=%s", message.task_id)
                await self._fail(message.task_id)
                await self._queue.acknowledge(message_id=message.message_id)
                return
        if not outcome.handled:
            await self._queue.acknowledge(message_id=message.message_id)

    async def _fail(self, task_id: str) -> None:
        try:
            await self._repository.force_fail(
                task_id=task_id,
                error_code=ErrorCodeEnum.PROVIDER_CALL_FAILED.value,
                error_message=_UNHANDLED_ERROR_MESSAGE,
                now_ms=now_ms(),
            )
        except Exception:  # noqa: BLE001
            logger.exception("lite video worker could not fail task_id=%s", task_id)

    async def _poll_loop(self) -> None:
        while not self._stopping.is_set():
            try:
                await self._poller.run_once()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - one bad round must not stop polling
                logger.exception("lite video poll round failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stopping.wait(), self._poll_interval)


__all__ = ["DEFAULT_VIDEO_POLL_INTERVAL_SECONDS", "LITE_VIDEO_CONSUMER_NAME", "LiteVideoWorker"]
