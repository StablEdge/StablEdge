"""Background poll worker for asynchronous video provider tasks."""

from __future__ import annotations

import asyncio
import logging
import os
import signal

from stabledge_mh.application.services.video_task_application_service import (
    VideoTaskApplicationService,
)
from stabledge_mh.config.constants import VIDEO_GENERATION_LOGGER
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.repo.video_generation_task_repository import VideoGenerationTaskRepository

logger = logging.getLogger(VIDEO_GENERATION_LOGGER)


class VideoTaskPollWorker:
    """Poll unfinished video tasks and persist terminal provider results."""

    def __init__(
        self,
        *,
        task_repository: VideoGenerationTaskRepository,
        task_service: VideoTaskApplicationService,
        poll_interval_seconds: int = 10,
        batch_size: int = 20,
        poll_concurrency: int = 1,
    ) -> None:
        self._task_repository = task_repository
        self._task_service = task_service
        self._poll_interval_seconds = max(1, int(poll_interval_seconds))
        self._batch_size = max(1, int(batch_size))
        self._poll_concurrency = max(1, int(poll_concurrency))
        self._stop_event = asyncio.Event()

    def request_stop(self) -> None:
        """Ask the loop to stop after the current sleep/process cycle."""

        self._stop_event.set()

    async def run_once(self) -> int:
        """Refresh one batch; return number of tasks attempted."""

        tasks = await self._task_repository.list_refreshable(limit=self._batch_size)
        semaphore = asyncio.Semaphore(min(self._poll_concurrency, len(tasks) or 1))

        async def _refresh_with_limit(task: VideoGenerationTask) -> None:
            async with semaphore:
                await self._refresh_safely(task)

        await asyncio.gather(*(_refresh_with_limit(task) for task in tasks))
        return len(tasks)

    async def run(self) -> None:
        """Run until stopped."""

        logger.info(
            "video_task_poll_worker started poll_interval_seconds=%d batch_size=%d "
            "poll_concurrency=%d",
            self._poll_interval_seconds,
            self._batch_size,
            self._poll_concurrency,
        )
        try:
            while not self._stop_event.is_set():
                await self.run_once()
                await asyncio.sleep(self._poll_interval_seconds)
        finally:
            logger.info("video_task_poll_worker stopped")

    async def _refresh_safely(self, task: VideoGenerationTask) -> None:
        try:
            updated = await self._task_service.refresh_task(task)
            logger.info(
                "video_task_poll_worker refreshed task_id=%s status=%s provider_task_id=%s",
                updated.task_id,
                updated.status.value,
                updated.provider_task_id,
            )
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "video_task_poll_worker refresh_failed task_id=%s provider_task_id=%s "
                "exception_type=%s",
                task.task_id,
                task.provider_task_id,
                type(exc).__name__,
                exc_info=True,
            )


async def _async_main() -> None:
    # Server entry point only; an embedding host builds its own runtime.
    from stabledge_mh.api.dependencies.video_runtime import (  # me-pack: server-only
        build_video_task_runtime,
    )

    runtime = build_video_task_runtime()
    worker = VideoTaskPollWorker(
        task_repository=runtime.task_repository,
        task_service=runtime.task_poll_service,
        poll_interval_seconds=int(os.getenv("VIDEO_TASK_WORKER_POLL_SECONDS", "10")),
        batch_size=int(os.getenv("VIDEO_TASK_WORKER_BATCH_SIZE", "20")),
        poll_concurrency=runtime.worker_settings.worker_concurrency,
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


__all__ = ["VideoTaskPollWorker", "main"]


if __name__ == "__main__":
    main()
