"""SQLite :class:`ImageGenerationJobRepository` of the Me core (``image_task`` in ``core.db``).

Semantics follow :class:`InMemoryImageGenerationJobRepository` method by
method (duplicate ``job_id`` / idempotency key -> ``ValueError``,
``mark_running`` checks the expected statuses, the other transitions write
through). One process owns the file and :class:`CoreDatabase` serialises
every call, so a read-modify-write never interleaves with another.

Me additions:

* the conversation id and purpose of the submitting request are kept on the
  row, so the usage row written later by the worker carries them;
* :meth:`count_unfinished` backs the queue limit (``IMAGE_QUEUE_FULL``);
* :meth:`fail_unfinished` runs at start-up: no task survives a restart,
  every ``queued`` / ``running`` row becomes ``failed`` / ``TASK_INTERRUPTED``;
* :meth:`purge_finished_before` drops finished rows after
  ``server.task_retention_days``.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable, Sequence

from stabledge_mh.domain.enums.image_job_kind_enum import ImageJobKindEnum
from stabledge_mh.domain.enums.image_job_status_enum import ImageJobStatusEnum
from stabledge_mh.domain.exceptions.image_job_state_conflict_exception import (
    ImageJobStateConflictException,
)
from stabledge_mh.domain.models.image_generation_job import ImageGenerationJob
from stabledge_mh.lite.core_db import CoreDatabase
from stabledge_mh.lite.task_rows import (
    NO_TASK_USAGE_CONTEXT,
    TASK_INTERRUPTED,
    TASK_INTERRUPTED_MESSAGE,
    TaskUsageContext,
    decode_row,
    encode_row,
)
from stabledge_mh.lite.usage_context import current_usage_context

_ENUMS = {"kind": ImageJobKindEnum, "status": ImageJobStatusEnum}
_UNFINISHED = (ImageJobStatusEnum.QUEUED.value, ImageJobStatusEnum.RUNNING.value)


def _decode(text: str) -> ImageGenerationJob:
    return decode_row(ImageGenerationJob, text, _ENUMS)


def _load(conn: sqlite3.Connection, job_id: str) -> ImageGenerationJob:
    row = conn.execute("SELECT body FROM image_task WHERE task_id = ?", (job_id,)).fetchone()
    if row is None:
        raise ValueError(f"image_generation_job not found for job_id='{job_id}'")
    return _decode(str(row["body"]))


def _save(conn: sqlite3.Connection, job: ImageGenerationJob) -> ImageGenerationJob:
    conn.execute(
        "UPDATE image_task SET status = ?, model_id = ?, started_ms = ?, finished_ms = ?,"
        " body = ? WHERE task_id = ?",
        (
            job.status.value,
            job.model_id,
            job.started_at_ms,
            job.finished_at_ms,
            encode_row(job),
            job.job_id,
        ),
    )
    return job


class LiteImageTaskRepository:
    """``image_task`` rows behind the server's image job services."""

    def __init__(self, db: CoreDatabase) -> None:
        self._db = db

    async def _update(
        self, job_id: str, change: Callable[[ImageGenerationJob], None]
    ) -> ImageGenerationJob:
        def run(conn: sqlite3.Connection) -> ImageGenerationJob:
            job = _load(conn, job_id)
            change(job)
            return _save(conn, job)

        return await self._db.run(run)

    async def create(self, job: ImageGenerationJob) -> ImageGenerationJob:
        if not job.job_id:
            raise ValueError("image_generation_job requires a non-empty job_id")
        context = current_usage_context()
        params = (
            job.job_id,
            job.status.value,
            job.model_id,
            job.caller_service,
            job.idempotency_key or None,
            job.gmt_create_ms,
            job.started_at_ms,
            job.finished_at_ms,
            context.conversation_id if context is not None else None,
            context.purpose if context is not None else None,
            encode_row(job),
        )

        def run(conn: sqlite3.Connection) -> None:
            try:
                conn.execute(
                    "INSERT INTO image_task (task_id, status, model_id, caller_service,"
                    " idempotency_key, created_ms, started_ms, finished_ms, conversation_id,"
                    " purpose, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    params,
                )
            except sqlite3.IntegrityError as exc:
                raise ValueError(
                    f"duplicate image_generation_job job_id='{job.job_id}' or idempotency key"
                ) from exc

        await self._db.run(run)
        return _decode(encode_row(job))

    async def get_by_job_id(self, job_id: str) -> ImageGenerationJob | None:
        row = await self._db.run(
            lambda conn: conn.execute(
                "SELECT body FROM image_task WHERE task_id = ?", (job_id,)
            ).fetchone()
        )
        return None if row is None else _decode(str(row["body"]))

    async def find_by_idempotency(
        self, *, caller_service: str, idempotency_key: str
    ) -> ImageGenerationJob | None:
        if not idempotency_key:
            return None
        row = await self._db.run(
            lambda conn: conn.execute(
                "SELECT body FROM image_task WHERE caller_service = ? AND idempotency_key = ?",
                (caller_service, idempotency_key),
            ).fetchone()
        )
        return None if row is None else _decode(str(row["body"]))

    async def mark_running(
        self,
        *,
        job_id: str,
        attempt_no: int,
        started_at_ms: int,
        now_ms: int,
        provider: str | None = None,
        provider_model_name: str | None = None,
        expected_statuses: Sequence[ImageJobStatusEnum] = (ImageJobStatusEnum.QUEUED,),
    ) -> ImageGenerationJob:
        allowed = tuple(expected_statuses)

        def change(job: ImageGenerationJob) -> None:
            if allowed and job.status not in allowed:
                raise ImageJobStateConflictException(
                    job_id=job_id,
                    expected_statuses=tuple(status.value for status in allowed),
                    actual_status=job.status.value,
                )
            job.status = ImageJobStatusEnum.RUNNING
            job.attempt_no = attempt_no
            job.started_at_ms = started_at_ms
            job.gmt_modified_ms = now_ms
            if provider is not None:
                job.provider = provider
            if provider_model_name is not None:
                job.provider_model_name = provider_model_name

        return await self._update(job_id, change)

    async def mark_succeeded(
        self,
        *,
        job_id: str,
        result_snapshot: dict,
        finished_at_ms: int,
        now_ms: int,
        record_id: str | None = None,
        provider: str | None = None,
        provider_model_name: str | None = None,
    ) -> ImageGenerationJob:
        def change(job: ImageGenerationJob) -> None:
            job.status = ImageJobStatusEnum.SUCCEEDED
            job.result_snapshot = dict(result_snapshot)
            job.finished_at_ms = finished_at_ms
            job.gmt_modified_ms = now_ms
            if record_id is not None:
                job.record_id = record_id
            if provider is not None:
                job.provider = provider
            if provider_model_name is not None:
                job.provider_model_name = provider_model_name

        return await self._update(job_id, change)

    async def mark_failed(
        self,
        *,
        job_id: str,
        error_code: str,
        error_message: str,
        http_status_code: int | None,
        finished_at_ms: int,
        now_ms: int,
        provider: str | None = None,
        provider_model_name: str | None = None,
    ) -> ImageGenerationJob:
        def change(job: ImageGenerationJob) -> None:
            job.status = ImageJobStatusEnum.FAILED
            job.error_code = error_code
            job.error_message = error_message
            job.http_status_code = http_status_code
            job.finished_at_ms = finished_at_ms
            job.gmt_modified_ms = now_ms
            if provider is not None:
                job.provider = provider
            if provider_model_name is not None:
                job.provider_model_name = provider_model_name

        return await self._update(job_id, change)

    async def mark_canceled(
        self, *, job_id: str, finished_at_ms: int, now_ms: int
    ) -> ImageGenerationJob:
        def change(job: ImageGenerationJob) -> None:
            job.status = ImageJobStatusEnum.CANCELED
            job.finished_at_ms = finished_at_ms
            job.gmt_modified_ms = now_ms

        return await self._update(job_id, change)

    async def find_stale_running(self, *, older_than_ms: int) -> list[ImageGenerationJob]:
        rows = await self._db.run(
            lambda conn: conn.execute(
                "SELECT body FROM image_task WHERE status = ? AND started_ms < ? ORDER BY seq",
                (ImageJobStatusEnum.RUNNING.value, older_than_ms),
            ).fetchall()
        )
        return [_decode(str(row["body"])) for row in rows]

    async def update_status(
        self, *, job_id: str, status: ImageJobStatusEnum, now_ms: int
    ) -> ImageGenerationJob:
        def change(job: ImageGenerationJob) -> None:
            job.status = status
            job.gmt_modified_ms = now_ms

        return await self._update(job_id, change)

    # ----- Me additions -----

    async def usage_context(self, job_id: str) -> TaskUsageContext:
        row = await self._db.run(
            lambda conn: conn.execute(
                "SELECT conversation_id, purpose FROM image_task WHERE task_id = ?", (job_id,)
            ).fetchone()
        )
        if row is None:
            return NO_TASK_USAGE_CONTEXT
        return TaskUsageContext(conversation_id=row["conversation_id"], purpose=row["purpose"])

    async def count_unfinished(self) -> int:
        row = await self._db.run(
            lambda conn: conn.execute(
                "SELECT COUNT(*) FROM image_task WHERE status IN (?, ?)", _UNFINISHED
            ).fetchone()
        )
        return int(row[0])

    async def fail_unfinished(self, *, now_ms: int) -> int:
        """Start-up: every ``queued`` / ``running`` row -> ``failed`` / ``TASK_INTERRUPTED``."""

        def run(conn: sqlite3.Connection) -> int:
            rows = conn.execute(
                "SELECT body FROM image_task WHERE status IN (?, ?) ORDER BY seq", _UNFINISHED
            ).fetchall()
            for row in rows:
                job = _decode(str(row["body"]))
                job.status = ImageJobStatusEnum.FAILED
                job.error_code = TASK_INTERRUPTED
                job.error_message = TASK_INTERRUPTED_MESSAGE
                job.http_status_code = None
                job.finished_at_ms = now_ms
                job.gmt_modified_ms = now_ms
                _save(conn, job)
            return len(rows)

        return await self._db.run_in_transaction(run)

    async def purge_finished_before(self, cutoff_ms: int) -> int:
        cursor = await self._db.run(
            lambda conn: conn.execute(
                "DELETE FROM image_task WHERE finished_ms IS NOT NULL AND finished_ms < ?",
                (cutoff_ms,),
            )
        )
        return int(cursor.rowcount)


__all__ = ["LiteImageTaskRepository"]
