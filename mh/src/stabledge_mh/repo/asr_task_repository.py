"""Repository contract for asynchronous ASR tasks.

Every method is a coroutine and every state change is one conditional write
(``WHERE status = ...``), so concurrent gateway processes sharing the store
can never both win the same transition. Times are aware UTC ``datetime``
values passed in by the service; implementations never read the clock.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from typing import Protocol

from stabledge_mh.domain.enums.asr_task_start_result_enum import AsrTaskStartResultEnum
from stabledge_mh.domain.enums.asr_task_status_enum import AsrTaskStatusEnum
from stabledge_mh.domain.models.asr_task import AsrTask, AsrTaskOutcome


class AsrTaskRepository(Protocol):
    """Protocol for storing and reading ASR task records."""

    async def create(
        self, task: AsrTask, *, worker_id: str, lease_expires_at: datetime
    ) -> AsrTask | None:
        """Insert ``task`` as ``waiting`` owned by ``worker_id``.

        :return: the stored task, or ``None`` when the id is already taken.
            An existing record is never overwritten, so an id clash cannot hand
            one company's task (and later its result) to another.
        """
        ...

    async def get_visible(
        self, task_id: str, *, company_uuid: str, visible_after: datetime
    ) -> AsrTask | None:
        """Return the ``company_uuid`` task if active or finished at/after ``visible_after``."""
        ...

    async def list_visible(
        self,
        *,
        company_uuid: str,
        visible_after: datetime,
        status: AsrTaskStatusEnum | None,
        limit: int,
    ) -> list[AsrTask]:
        """Return visible tasks of one company, newest first, at most ``limit``."""
        ...

    async def count_visible_by_status(
        self, *, company_uuid: str, visible_after: datetime
    ) -> dict[AsrTaskStatusEnum, int]:
        """Return visible task counts of one company per status (absent = 0)."""
        ...

    async def cancel_if_waiting(
        self,
        task_id: str,
        *,
        company_uuid: str,
        visible_after: datetime,
        error: str,
        now: datetime,
    ) -> AsrTask:
        """Atomically cancel a ``waiting`` task owned by ``company_uuid``.

        :raises AsrTaskNotFoundException: unknown, no longer visible, or another
            company's task.
        :raises AsrTaskNotCancellableException: the task is not ``waiting``.
        """
        ...

    async def start_if_waiting(self, task_id: str, *, worker_id: str, now: datetime) -> bool:
        """Move this worker's ``waiting`` task to ``processing``.

        :return: ``False`` when nothing changed (cancelled, reclaimed, absent).
        """
        ...

    async def start_if_capacity(
        self, task_id: str, *, worker_id: str, model_id: str, limit: int, now: datetime
    ) -> AsrTaskStartResultEnum:
        """Like :meth:`start_if_waiting`, but only while fewer than ``limit``
        tasks of ``model_id`` with a live lease (``lease_expires_at > now``) are
        ``processing`` in all gateway processes together (16.6).

        Starts of one model are serialised, so two callers never both take the
        last place. A task that is no longer this worker's ``waiting`` task is
        ``GONE`` even when the model is full.

        Below the limit, a keyed task is ``DUPLICATE`` while a task of the same
        company with the same ``reuse_key`` is ``processing`` with a live lease:
        identical tasks never run at once (16.7). The reuse key holds the
        model, so they share the serialised start. A full model answers
        ``FULL`` first.
        """
        ...

    async def finish_if_processing(
        self, task_id: str, *, worker_id: str, outcome: AsrTaskOutcome, now: datetime
    ) -> bool:
        """Write the terminal ``outcome`` of this worker's ``processing`` task.

        A ``completed`` outcome with ``usage`` (migration 117) also stores the
        usage and list price on the task and records the task's single usage
        row (``multimedia_usage``) in the same transaction; nothing is
        recorded when the transition does not happen. A usage row that cannot
        be written never undoes the transition (it is logged instead).

        :return: ``False`` when the task is no longer ``processing`` (reclaimed).
        """
        ...

    async def renew_leases(
        self, task_ids: Sequence[str], *, worker_id: str, lease_expires_at: datetime
    ) -> set[str]:
        """Extend the lease of this worker's active tasks among ``task_ids``.

        :return: the ids whose lease was extended. A left-out id is finished
            (cancelled through any process, or reclaimed) or unknown.
        """
        ...

    async def fail_expired_leases(
        self, *, now: datetime, error_code: str, error: str
    ) -> list[AsrTask]:
        """Fail active tasks of any worker whose lease expired before ``now``."""
        ...

    async def fail_owned_active(
        self, *, worker_id: str, now: datetime, error_code: str, error: str
    ) -> list[AsrTask]:
        """Fail every active task of ``worker_id`` (gateway shutdown)."""
        ...

    async def find_reusable(
        self, reuse_key: str, *, company_uuid: str, finished_after: datetime
    ) -> AsrTask | None:
        """Return the newest ``completed`` task of ``company_uuid`` with this
        ``reuse_key`` that still holds a result and finished at/after
        ``finished_after`` (result reuse); ``None`` if none.
        """
        ...

    async def has_processing(self, *, model_id: str, now: datetime) -> bool:
        """Whether any worker has a task of ``model_id`` in ``processing`` with a
        live lease (``lease_expires_at > now``; ``/is_running`` busy
        answer). A task of a process that died stops counting when its
        lease lapses, as in :meth:`start_if_capacity`.
        """
        ...


__all__ = ["AsrTaskRepository"]
