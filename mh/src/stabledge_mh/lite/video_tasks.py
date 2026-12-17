"""SQLite :class:`VideoGenerationTaskRepository` of the Me core (``video_task`` in ``core.db``).

Semantics follow :class:`SqlAlchemyVideoGenerationTaskRepository` method by
method: every transition goes through
:meth:`VideoTaskStatusEnum.assert_can_transition_to`, ``mark_submitting`` /
``mark_running`` also check the expected statuses, a duplicate task id or
idempotency key raises ``ValueError``. :class:`CoreDatabase` serialises every
call, so a read-modify-write never interleaves with another.

Me additions (same as :mod:`app.lite.image_tasks`): the submitting request's
conversation id and purpose, :meth:`count_unfinished`, the start-up sweep
:meth:`fail_unsubmitted` and :meth:`purge_finished_before`. Unlike image
tasks, a video task that already has an upstream task id survives a restart:
:meth:`list_refreshable` hands it to the poller again, so the upstream job
is neither lost nor paid twice.

Upstream request / response and result snapshots are stored compacted: strings longer
than :data:`SNAPSHOT_STRING_MAX_CHARS` (inline base64 images and videos) are
replaced by a short marker, so ``core.db`` never holds media bytes (the
result itself is a local file by then). ``on_finished`` runs once when a
row becomes ``succeeded`` / ``failed`` / ``expired`` (not ``canceled``, not
the start-up sweep); the core writes the task's usage row there.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

from stabledge_mh.domain.enums.video_task_status_enum import TERMINAL_STATES, VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.video_task_state_conflict_exception import (
    VideoTaskStateConflictException,
)
from stabledge_mh.domain.models.video_generation_task import VideoGenerationTask
from stabledge_mh.infra.logging.logger import get_logger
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

logger = get_logger("model_hub.lite.video_tasks")

_ENUMS = {"status": VideoTaskStatusEnum}
_TERMINAL = tuple(sorted(status.value for status in TERMINAL_STATES))
_TERMINAL_SQL = ", ".join("?" for _ in _TERMINAL)
_REFRESHABLE = (
    VideoTaskStatusEnum.SUBMITTED.value,
    VideoTaskStatusEnum.RUNNING.value,
    VideoTaskStatusEnum.QUEUED.value,
)
_REPORTED = frozenset(
    {VideoTaskStatusEnum.SUCCEEDED, VideoTaskStatusEnum.FAILED, VideoTaskStatusEnum.EXPIRED}
)
SNAPSHOT_STRING_MAX_CHARS = 4096

FinishedHook = Callable[[VideoGenerationTask], Awaitable[None]]


def compact_snapshot(value: Any) -> Any:
    """Copy of ``value`` with every string over the limit replaced by a marker."""
    if isinstance(value, str):
        if len(value) > SNAPSHOT_STRING_MAX_CHARS:
            return f"<omitted {len(value)} chars>"
        return value
    if isinstance(value, dict):
        return {key: compact_snapshot(item) for key, item in value.items()}
    if isinstance(value, list):
        return [compact_snapshot(item) for item in value]
    return value


def _decode(text: str) -> VideoGenerationTask:
    return decode_row(VideoGenerationTask, text, _ENUMS)


def _load(conn: sqlite3.Connection, task_id: str) -> VideoGenerationTask:
    row = conn.execute("SELECT body FROM video_task WHERE task_id = ?", (task_id,)).fetchone()
    if row is None:
        raise ValueError(f"video_generation_task not found for task_id='{task_id}'")
    return _decode(str(row["body"]))


def _save(conn: sqlite3.Connection, task: VideoGenerationTask) -> VideoGenerationTask:
    conn.execute(
        "UPDATE video_task SET status = ?, model_id = ?, provider_task_id = ?, next_poll_ms = ?,"
        " finished_ms = ?, body = ? WHERE task_id = ?",
        (
            task.status.value,
            task.model_id,
            task.provider_task_id,
            task.next_poll_at_ms,
            task.finished_at_ms,
            encode_row(task),
            task.task_id,
        ),
    )
    return task


def _force_fail(task: VideoGenerationTask, code: str, message: str, now_ms: int) -> None:
    task.status = VideoTaskStatusEnum.FAILED
    task.error_code = code
    task.error_message = message
    task.http_status_code = None
    task.next_poll_at_ms = None
    task.finished_at_ms = now_ms
    task.gmt_modified_ms = now_ms


def _check_expected(
    task: VideoGenerationTask,
    allowed: tuple[VideoTaskStatusEnum, ...],
    target: VideoTaskStatusEnum,
) -> None:
    if allowed and task.status not in allowed:
        raise VideoTaskStateConflictException(
            task_id=task.task_id,
            current_status=task.status.value,
            target_status=target.value,
        )
    task.status.assert_can_transition_to(target, task_id=task.task_id)


class LiteVideoTaskRepository:
    """``video_task`` rows behind the server's video task services."""

    def __init__(self, db: CoreDatabase, *, on_finished: FinishedHook | None = None) -> None:
        self._db = db
        self._on_finished = on_finished

    def set_on_finished(self, hook: FinishedHook | None) -> None:
        self._on_finished = hook

    async def _report(self, task: VideoGenerationTask) -> None:
        if self._on_finished is None:
            return
        try:
            await self._on_finished(task)
        except Exception:  # noqa: BLE001 - reporting never changes the task
            logger.exception("video task finished hook failed task_id=%s", task.task_id)

    async def _update(
        self, task_id: str, change: Callable[[VideoGenerationTask], None]
    ) -> VideoGenerationTask:
        finished: list[bool] = [False]

        def run(conn: sqlite3.Connection) -> VideoGenerationTask:
            task = _load(conn, task_id)
            was_open = task.status not in TERMINAL_STATES
            change(task)
            finished[0] = was_open and task.status in _REPORTED
            return _save(conn, task)

        task = await self._db.run(run)
        if finished[0]:
            await self._report(task)
        return task

    async def _one(self, sql: str, params: tuple[object, ...]) -> VideoGenerationTask | None:
        row = await self._db.run(lambda conn: conn.execute(sql, params).fetchone())
        return None if row is None else _decode(str(row["body"]))

    async def create(self, task: VideoGenerationTask) -> VideoGenerationTask:
        if not task.task_id:
            raise ValueError("video_generation_task requires a non-empty task_id")
        context = current_usage_context()
        params = (
            task.task_id,
            task.status.value,
            task.model_id,
            task.caller_service,
            task.idempotency_key or None,
            task.provider_task_id,
            task.gmt_create_ms,
            task.next_poll_at_ms,
            task.finished_at_ms,
            context.conversation_id if context is not None else None,
            context.purpose if context is not None else None,
            encode_row(task),
        )

        def run(conn: sqlite3.Connection) -> None:
            try:
                conn.execute(
                    "INSERT INTO video_task (task_id, status, model_id, caller_service,"
                    " idempotency_key, provider_task_id, created_ms, next_poll_ms, finished_ms,"
                    " conversation_id, purpose, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    params,
                )
            except sqlite3.IntegrityError as exc:
                raise ValueError(
                    f"duplicate video_generation_task task_id='{task.task_id}'"
                ) from exc

        await self._db.run(run)
        return _decode(encode_row(task))

    async def get_by_task_id(self, task_id: str) -> VideoGenerationTask | None:
        return await self._one("SELECT body FROM video_task WHERE task_id = ?", (task_id,))

    async def get_by_provider_task_id(self, provider_task_id: str) -> VideoGenerationTask | None:
        return await self._one(
            "SELECT body FROM video_task WHERE provider_task_id = ? ORDER BY seq DESC LIMIT 1",
            (provider_task_id,),
        )

    async def find_by_idempotency(
        self, *, caller_service: str, idempotency_key: str
    ) -> VideoGenerationTask | None:
        if not idempotency_key:
            return None
        return await self._one(
            "SELECT body FROM video_task WHERE caller_service = ? AND idempotency_key = ?",
            (caller_service, idempotency_key),
        )

    async def list_refreshable(self, *, limit: int) -> list[VideoGenerationTask]:
        def run(conn: sqlite3.Connection) -> list[sqlite3.Row]:
            return conn.execute(
                "SELECT body FROM video_task WHERE status IN (?, ?, ?)"
                " AND provider_task_id IS NOT NULL",
                _REFRESHABLE,
            ).fetchall()

        tasks = [_decode(str(row["body"])) for row in await self._db.run(run)]
        tasks.sort(key=lambda task: task.gmt_modified_ms)
        return tasks[: max(1, int(limit))]

    async def mark_submitted(
        self,
        *,
        task_id: str,
        provider_task_id: str,
        submitted_at_ms: int,
        now_ms: int,
        provider_request_snapshot: dict | None = None,
    ) -> VideoGenerationTask:
        def change(task: VideoGenerationTask) -> None:
            task.status.assert_can_transition_to(VideoTaskStatusEnum.SUBMITTED, task_id=task_id)
            task.status = VideoTaskStatusEnum.SUBMITTED
            task.provider_task_id = provider_task_id
            if provider_request_snapshot is not None:
                task.provider_request_snapshot = compact_snapshot(dict(provider_request_snapshot))
            task.submitted_at_ms = submitted_at_ms
            task.gmt_modified_ms = now_ms

        return await self._update(task_id, change)

    async def mark_submitting(
        self,
        *,
        task_id: str,
        started_at_ms: int,
        now_ms: int,
        attempt_count: int | None = None,
        expected_statuses: Sequence[VideoTaskStatusEnum] = (VideoTaskStatusEnum.QUEUED,),
    ) -> VideoGenerationTask:
        allowed = tuple(expected_statuses)

        def change(task: VideoGenerationTask) -> None:
            _check_expected(task, allowed, VideoTaskStatusEnum.SUBMITTING)
            task.status = VideoTaskStatusEnum.SUBMITTING
            task.started_at_ms = started_at_ms
            if attempt_count is not None:
                task.attempt_count = attempt_count
            task.gmt_modified_ms = now_ms

        return await self._update(task_id, change)

    async def mark_running(
        self,
        *,
        task_id: str,
        started_at_ms: int,
        now_ms: int,
        attempt_count: int | None = None,
        last_poll_at_ms: int | None = None,
        next_poll_at_ms: int | None = None,
        expected_statuses: Sequence[VideoTaskStatusEnum] = (VideoTaskStatusEnum.SUBMITTED,),
    ) -> VideoGenerationTask:
        allowed = tuple(expected_statuses)

        def change(task: VideoGenerationTask) -> None:
            _check_expected(task, allowed, VideoTaskStatusEnum.RUNNING)
            task.status = VideoTaskStatusEnum.RUNNING
            task.started_at_ms = started_at_ms
            if attempt_count is not None:
                task.attempt_count = attempt_count
            if last_poll_at_ms is not None:
                task.last_poll_at_ms = last_poll_at_ms
            if next_poll_at_ms is not None:
                task.next_poll_at_ms = next_poll_at_ms
            task.gmt_modified_ms = now_ms

        return await self._update(task_id, change)

    async def mark_succeeded(
        self,
        *,
        task_id: str,
        result_snapshot: dict,
        provider_response_snapshot: dict | None,
        raw_usage: dict | None,
        finished_at_ms: int,
        now_ms: int,
    ) -> VideoGenerationTask:
        return await self.mark_result(
            task_id=task_id,
            status=VideoTaskStatusEnum.SUCCEEDED,
            result_snapshot=result_snapshot,
            provider_response_snapshot=provider_response_snapshot,
            raw_usage=raw_usage,
            error_code=None,
            error_message=None,
            http_status_code=None,
            finished_at_ms=finished_at_ms,
            now_ms=now_ms,
        )

    async def mark_failed(
        self,
        *,
        task_id: str,
        error_code: str,
        error_message: str,
        http_status_code: int | None,
        provider_response_snapshot: dict | None,
        finished_at_ms: int,
        now_ms: int,
    ) -> VideoGenerationTask:
        return await self.mark_result(
            task_id=task_id,
            status=VideoTaskStatusEnum.FAILED,
            result_snapshot=None,
            provider_response_snapshot=provider_response_snapshot,
            raw_usage=None,
            error_code=error_code,
            error_message=error_message,
            http_status_code=http_status_code,
            finished_at_ms=finished_at_ms,
            now_ms=now_ms,
        )

    async def mark_expired(
        self,
        *,
        task_id: str,
        error_code: str,
        error_message: str,
        provider_response_snapshot: dict | None,
        finished_at_ms: int,
        now_ms: int,
    ) -> VideoGenerationTask:
        return await self.mark_result(
            task_id=task_id,
            status=VideoTaskStatusEnum.EXPIRED,
            result_snapshot=None,
            provider_response_snapshot=provider_response_snapshot,
            raw_usage=None,
            error_code=error_code,
            error_message=error_message,
            http_status_code=None,
            finished_at_ms=finished_at_ms,
            now_ms=now_ms,
        )

    async def mark_canceled(
        self, *, task_id: str, finished_at_ms: int, now_ms: int
    ) -> VideoGenerationTask:
        return await self.mark_result(
            task_id=task_id,
            status=VideoTaskStatusEnum.CANCELED,
            result_snapshot=None,
            provider_response_snapshot=None,
            raw_usage=None,
            error_code=None,
            error_message=None,
            http_status_code=None,
            finished_at_ms=finished_at_ms,
            now_ms=now_ms,
        )

    async def mark_result(
        self,
        *,
        task_id: str,
        status: VideoTaskStatusEnum,
        result_snapshot: dict | None,
        provider_response_snapshot: dict | None,
        raw_usage: dict | None,
        error_code: str | None,
        error_message: str | None,
        http_status_code: int | None,
        finished_at_ms: int | None,
        now_ms: int,
    ) -> VideoGenerationTask:
        def change(task: VideoGenerationTask) -> None:
            task.status.assert_can_transition_to(status, task_id=task_id)
            task.status = status
            task.result_snapshot = (
                compact_snapshot(dict(result_snapshot)) if result_snapshot is not None else None
            )
            task.provider_response_snapshot = (
                compact_snapshot(dict(provider_response_snapshot))
                if provider_response_snapshot is not None
                else None
            )
            task.raw_usage = dict(raw_usage) if raw_usage is not None else None
            task.error_code = error_code
            task.error_message = error_message
            task.http_status_code = http_status_code
            task.finished_at_ms = finished_at_ms
            task.gmt_modified_ms = now_ms

        return await self._update(task_id, change)

    # ----- Me additions -----

    async def usage_context(self, task_id: str) -> TaskUsageContext:
        row = await self._db.run(
            lambda conn: conn.execute(
                "SELECT conversation_id, purpose FROM video_task WHERE task_id = ?", (task_id,)
            ).fetchone()
        )
        if row is None:
            return NO_TASK_USAGE_CONTEXT
        return TaskUsageContext(conversation_id=row["conversation_id"], purpose=row["purpose"])

    async def count_unfinished(self) -> int:
        row = await self._db.run(
            lambda conn: conn.execute(
                f"SELECT COUNT(*) FROM video_task WHERE status NOT IN ({_TERMINAL_SQL})",
                _TERMINAL,
            ).fetchone()
        )
        return int(row[0])

    async def fail_unsubmitted(self, *, now_ms: int) -> int:
        """Start-up: unfinished rows without an upstream task id -> ``TASK_INTERRUPTED``.

        Bypasses the lifecycle table on purpose (a ``queued`` row may not
        normally become ``failed``). Rows with an upstream task id are left
        for the poller.
        """

        def run(conn: sqlite3.Connection) -> int:
            rows = conn.execute(
                f"SELECT body FROM video_task WHERE status NOT IN ({_TERMINAL_SQL})"
                " AND provider_task_id IS NULL ORDER BY seq",
                _TERMINAL,
            ).fetchall()
            for row in rows:
                task = _decode(str(row["body"]))
                _force_fail(task, TASK_INTERRUPTED, TASK_INTERRUPTED_MESSAGE, now_ms)
                _save(conn, task)
            return len(rows)

        return await self._db.run_in_transaction(run)

    async def force_fail(
        self, *, task_id: str, error_code: str, error_message: str, now_ms: int
    ) -> VideoGenerationTask | None:
        """Fail an unfinished row whatever its status (worker crash); ``None`` if finished."""

        def run(conn: sqlite3.Connection) -> VideoGenerationTask | None:
            task = _load(conn, task_id)
            if task.status in TERMINAL_STATES:
                return None
            _force_fail(task, error_code, error_message, now_ms)
            return _save(conn, task)

        failed = await self._db.run(run)
        if failed is not None:
            await self._report(failed)
        return failed

    async def purge_finished_before(self, cutoff_ms: int) -> int:
        cursor = await self._db.run(
            lambda conn: conn.execute(
                "DELETE FROM video_task WHERE finished_ms IS NOT NULL AND finished_ms < ?",
                (cutoff_ms,),
            )
        )
        return int(cursor.rowcount)


__all__ = ["SNAPSHOT_STRING_MAX_CHARS", "LiteVideoTaskRepository", "compact_snapshot"]
