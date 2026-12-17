"""SQLite :class:`AsrTaskRepository` of the Me core (``asr_task`` in ``core.db``).

Semantics follow :class:`InMemoryAsrTaskRepository` / the SQL repository
method by method: every transition is conditional on the current status
(and on the owning worker for start / finish / lease renewal), finished
tasks only drop out of the visibility window, ``updated_at`` is the finish
time, else the start time. One process owns the file and
:class:`CoreDatabase` serialises every call, so a method's statements never
interleave with another's; multi-statement writes still run in one
transaction so a crash leaves no half-written transition.

Me additions:

* the conversation id and purpose of the submitting request (usage context)
  are kept on the task, so its ``usage_record`` row carries them although it
  is written later by a worker thread;
* every ``completed`` or ``failed`` finish writes one ``usage_record`` row
  (modality ``voice``, endpoint ``asr``, quantity = audio seconds); cancelled
  tasks never reached the upstream and record nothing;
* :meth:`purge_finished_before` drops finished tasks after
  ``server.task_retention_days``.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Sequence
from dataclasses import asdict, replace
from datetime import datetime, timezone
from decimal import Decimal
from enum import Enum
from typing import Any, TypeVar

from stabledge_mh.config.asr_constants import (
    ASR_AUDIO_SECONDS_QUANTUM,
    ASR_TASK_ERROR_MESSAGE_MAX_CHARS,
    ASR_TASK_LEASE_RENEW_CHUNK_SIZE,
    ASR_TASK_LOGGER,
)
from stabledge_mh.domain.enums.asr_task_start_result_enum import AsrTaskStartResultEnum
from stabledge_mh.domain.enums.asr_task_status_enum import AsrTaskStatusEnum
from stabledge_mh.domain.enums.asr_task_type_enum import AsrTaskTypeEnum
from stabledge_mh.domain.enums.asr_unpriced_reason_enum import AsrUnpricedReasonEnum
from stabledge_mh.domain.exceptions.asr_task_exception import (
    AsrTaskNotCancellableException,
    AsrTaskNotFoundException,
)
from stabledge_mh.domain.models.asr_task import (
    AsrDialogueResult,
    AsrSentence,
    AsrSentencesResult,
    AsrTask,
    AsrTaskOutcome,
    AsrTaskPricing,
    AsrTaskResult,
    AsrTaskUsage,
    AsrTextResult,
    format_task_time,
    parse_task_time,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.lite.config_model import LiteModelEntry
from stabledge_mh.lite.config_store import ConfigStore
from stabledge_mh.lite.constants import MODALITY_VOICE, USAGE_OUTCOME_ERROR, USAGE_OUTCOME_SUCCESS
from stabledge_mh.lite.core_db import CoreDatabase
from stabledge_mh.lite.usage_context import USAGE_ENDPOINT_ASR, current_usage_context
from stabledge_mh.lite.usage_store import UsageRow, UsageStore, utc_timestamp
from stabledge_mh.repo.asr_task_repository import AsrTaskRepository

logger = get_logger(ASR_TASK_LOGGER)

T = TypeVar("T")

USAGE_QUANTITY_UNIT_SECOND = "second"
_SECONDS_QUANTUM = Decimal(ASR_AUDIO_SECONDS_QUANTUM)
_ACTIVE = (AsrTaskStatusEnum.PENDING.value, AsrTaskStatusEnum.PROCESSING.value)
_RECORDED_STATUSES = frozenset({AsrTaskStatusEnum.COMPLETED, AsrTaskStatusEnum.FAILED})
_COLUMNS = (
    "task_id, task_type, status, created_at, started_at, finished_at, user_uuid, company_uuid, "
    "caller_service, trace_id, request_id, model_id, provider, reuse_key, result, "
    "error_message, error_code, audio_seconds, usage, conversation_id, purpose"
)
_VISIBLE = "company_uuid = ? AND (finished_at IS NULL OR finished_at >= ?)"
_PRICING_DECIMALS = ("amount", "list_amount", "unit_price", "price_per_hour")


def db_time(value: datetime) -> str:
    """Aware instant -> fixed-width UTC text with microseconds (text order = time order)."""
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _from_db_time(text: str) -> datetime:
    return datetime.strptime(text, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)


# ----- JSON codecs -----


def _jsonable(value: Any) -> Any:
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, dict):
        return {key: _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    return value


def _result_to_json(result: AsrTaskResult | None) -> str | None:
    return None if result is None else json.dumps(asdict(result), ensure_ascii=False)


def _text_result(data: dict[str, Any]) -> AsrTaskResult:
    return AsrTextResult(text=data["text"], audio_path=data["audio_path"])


def _dialogue_result(data: dict[str, Any]) -> AsrTaskResult:
    return AsrDialogueResult(dialogue=tuple(data["dialogue"]), audio_path=data["audio_path"])


def _sentences_result(data: dict[str, Any]) -> AsrTaskResult:
    sentences = tuple(AsrSentence(**sentence) for sentence in data["sentences"])
    return AsrSentencesResult(sentences=sentences, audio_path=data["audio_path"])


_RESULT_READERS: dict[AsrTaskTypeEnum, Callable[[dict[str, Any]], AsrTaskResult]] = {
    AsrTaskTypeEnum.TEXT: _text_result,
    AsrTaskTypeEnum.TEXT_SPK: _dialogue_result,
    AsrTaskTypeEnum.TEXT_SPK_TIME: _sentences_result,
}


def _result_from_json(task_type: AsrTaskTypeEnum, text: str | None) -> AsrTaskResult | None:
    return None if text is None else _RESULT_READERS[task_type](json.loads(text))


def _usage_to_json(usage: AsrTaskUsage | None) -> str | None:
    """Decimals as fixed-point text, the unpriced reason as its value."""
    return None if usage is None else json.dumps(_jsonable(asdict(usage)), ensure_ascii=False)


def _usage_from_json(text: str | None) -> AsrTaskUsage | None:
    if text is None:
        return None
    data = json.loads(text)
    pricing = dict(data["pricing"])
    for key in _PRICING_DECIMALS:
        if pricing.get(key) is not None:
            pricing[key] = Decimal(str(pricing[key]))
    reason = pricing.get("unpriced_reason")
    pricing["unpriced_reason"] = None if reason is None else AsrUnpricedReasonEnum(reason)
    return AsrTaskUsage(
        audio_seconds=data.get("audio_seconds"),
        audio_seconds_source=data.get("audio_seconds_source"),
        provider_model=str(data.get("provider_model") or ""),
        pricing=AsrTaskPricing(**pricing),
        reused_from_task_id=data.get("reused_from_task_id"),
    )


def _clip(message: str | None) -> str | None:
    return None if message is None else message[:ASR_TASK_ERROR_MESSAGE_MAX_CHARS]


def _to_domain(row: sqlite3.Row) -> AsrTask:
    task_type = AsrTaskTypeEnum(row["task_type"])
    updated = row["finished_at"] or row["started_at"]
    return AsrTask(
        task_id=row["task_id"],
        task_type=task_type,
        status=AsrTaskStatusEnum(row["status"]),
        created_at=format_task_time(_from_db_time(row["created_at"])),
        user_uuid=row["user_uuid"],
        company_uuid=row["company_uuid"],
        caller_service=row["caller_service"],
        trace_id=row["trace_id"],
        request_id=row["request_id"],
        updated_at=None if updated is None else format_task_time(_from_db_time(updated)),
        result=_result_from_json(task_type, row["result"]),
        error=row["error_message"],
        model_id=row["model_id"],
        provider=row["provider"],
        reuse_key=row["reuse_key"],
        usage=_usage_from_json(row["usage"]),
    )


def _transaction(conn: sqlite3.Connection, fn: Callable[[sqlite3.Connection], T]) -> T:
    conn.execute("BEGIN IMMEDIATE")
    try:
        result = fn(conn)
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    conn.execute("COMMIT")
    return result


class LiteAsrTaskRepository(AsrTaskRepository):
    """``asr_task`` rows in ``core.db``; finished tasks also land in ``usage_record``."""

    def __init__(
        self, db: CoreDatabase, usage_store: UsageStore, config_store: ConfigStore
    ) -> None:
        self._db = db
        self._usage_store = usage_store
        self._config_store = config_store

    # ----- reads -----

    async def get_visible(
        self, task_id: str, *, company_uuid: str, visible_after: datetime
    ) -> AsrTask | None:
        sql = f"SELECT {_COLUMNS} FROM asr_task WHERE task_id = ? AND {_VISIBLE}"
        params = [task_id, company_uuid, db_time(visible_after)]
        row = await self._db.run(lambda conn: conn.execute(sql, params).fetchone())
        return None if row is None else _to_domain(row)

    async def list_visible(
        self,
        *,
        company_uuid: str,
        visible_after: datetime,
        status: AsrTaskStatusEnum | None,
        limit: int,
    ) -> list[AsrTask]:
        where = _VISIBLE
        params: list[Any] = [company_uuid, db_time(visible_after)]
        if status is not None:
            where += " AND status = ?"
            params.append(status.value)
        sql = (
            f"SELECT {_COLUMNS} FROM asr_task WHERE {where} "
            "ORDER BY created_at DESC, seq DESC LIMIT ?"
        )
        rows = await self._db.run(lambda conn: conn.execute(sql, [*params, limit]).fetchall())
        return [_to_domain(row) for row in rows]

    async def count_visible_by_status(
        self, *, company_uuid: str, visible_after: datetime
    ) -> dict[AsrTaskStatusEnum, int]:
        sql = f"SELECT status, COUNT(*) AS n FROM asr_task WHERE {_VISIBLE} GROUP BY status"
        params = [company_uuid, db_time(visible_after)]
        rows = await self._db.run(lambda conn: conn.execute(sql, params).fetchall())
        return {AsrTaskStatusEnum(row["status"]): int(row["n"]) for row in rows}

    async def find_reusable(
        self, reuse_key: str, *, company_uuid: str, finished_after: datetime
    ) -> AsrTask | None:
        sql = (
            f"SELECT {_COLUMNS} FROM asr_task WHERE reuse_key = ? AND company_uuid = ? "
            "AND status = ? AND result IS NOT NULL AND finished_at >= ? "
            "ORDER BY finished_at DESC, seq DESC LIMIT 1"
        )
        params = [
            reuse_key,
            company_uuid,
            AsrTaskStatusEnum.COMPLETED.value,
            db_time(finished_after),
        ]
        row = await self._db.run(lambda conn: conn.execute(sql, params).fetchone())
        return None if row is None else _to_domain(row)

    async def has_processing(self, *, model_id: str, now: datetime) -> bool:
        sql = (
            "SELECT 1 FROM asr_task WHERE model_id = ? AND status = ? AND lease_expires_at > ? "
            "LIMIT 1"
        )
        params = [model_id, AsrTaskStatusEnum.PROCESSING.value, db_time(now)]
        row = await self._db.run(lambda conn: conn.execute(sql, params).fetchone())
        return row is not None

    # ----- transitions -----

    async def create(
        self, task: AsrTask, *, worker_id: str, lease_expires_at: datetime
    ) -> AsrTask | None:
        context = current_usage_context()
        sql = (
            "INSERT OR IGNORE INTO asr_task (task_id, task_type, status, created_at, user_uuid, "
            "company_uuid, caller_service, trace_id, request_id, model_id, provider, reuse_key, "
            "worker_id, lease_expires_at, conversation_id, purpose) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        params = [
            task.task_id,
            task.task_type.value,
            AsrTaskStatusEnum.PENDING.value,
            db_time(parse_task_time(task.created_at)),
            task.user_uuid,
            task.company_uuid,
            task.caller_service,
            task.trace_id,
            task.request_id,
            task.model_id,
            task.provider,
            task.reuse_key,
            worker_id,
            db_time(lease_expires_at),
            context.conversation_id if context else None,
            context.purpose if context else None,
        ]
        cursor = await self._db.run(lambda conn: conn.execute(sql, params))
        if cursor.rowcount != 1:
            return None
        return replace(
            task,
            status=AsrTaskStatusEnum.PENDING,
            updated_at=None,
            result=None,
            error=None,
            usage=None,
        )

    async def cancel_if_waiting(
        self,
        task_id: str,
        *,
        company_uuid: str,
        visible_after: datetime,
        error: str,
        now: datetime,
    ) -> AsrTask:
        select = f"SELECT {_COLUMNS} FROM asr_task WHERE task_id = ? AND {_VISIBLE}"
        select_params = [task_id, company_uuid, db_time(visible_after)]

        def work(conn: sqlite3.Connection) -> sqlite3.Row:
            row = conn.execute(select, select_params).fetchone()
            if row is None:
                raise AsrTaskNotFoundException(task_id)
            if row["status"] != AsrTaskStatusEnum.PENDING.value:
                raise AsrTaskNotCancellableException(task_id, row["status"])
            conn.execute(
                "UPDATE asr_task SET status = ?, error_message = ?, finished_at = ? "
                "WHERE task_id = ? AND status = ?",
                [
                    AsrTaskStatusEnum.CANCELLED.value,
                    _clip(error),
                    db_time(now),
                    task_id,
                    AsrTaskStatusEnum.PENDING.value,
                ],
            )
            return conn.execute(
                f"SELECT {_COLUMNS} FROM asr_task WHERE task_id = ?", [task_id]
            ).fetchone()

        row = await self._db.run(lambda conn: _transaction(conn, work))
        return _to_domain(row)

    async def start_if_waiting(self, task_id: str, *, worker_id: str, now: datetime) -> bool:
        cursor = await self._db.run(lambda conn: self._start(conn, task_id, worker_id, now))
        return cursor.rowcount == 1

    @staticmethod
    def _start(
        conn: sqlite3.Connection, task_id: str, worker_id: str, now: datetime
    ) -> sqlite3.Cursor:
        return conn.execute(
            "UPDATE asr_task SET status = ?, started_at = ? "
            "WHERE task_id = ? AND worker_id = ? AND status = ?",
            [
                AsrTaskStatusEnum.PROCESSING.value,
                db_time(now),
                task_id,
                worker_id,
                AsrTaskStatusEnum.PENDING.value,
            ],
        )

    async def start_if_capacity(
        self, task_id: str, *, worker_id: str, model_id: str, limit: int, now: datetime
    ) -> AsrTaskStartResultEnum:
        stamp = db_time(now)
        processing = AsrTaskStatusEnum.PROCESSING.value

        def work(conn: sqlite3.Connection) -> AsrTaskStartResultEnum:
            own = conn.execute(
                "SELECT company_uuid, reuse_key FROM asr_task "
                "WHERE task_id = ? AND worker_id = ? AND status = ?",
                [task_id, worker_id, AsrTaskStatusEnum.PENDING.value],
            ).fetchone()
            if own is None:
                return AsrTaskStartResultEnum.GONE
            running = conn.execute(
                "SELECT COUNT(*) FROM asr_task WHERE model_id = ? AND status = ? "
                "AND lease_expires_at > ?",
                [model_id, processing, stamp],
            ).fetchone()[0]
            if int(running) >= limit:
                return AsrTaskStartResultEnum.FULL
            if own["reuse_key"] is not None:
                duplicate = conn.execute(
                    "SELECT 1 FROM asr_task WHERE model_id = ? AND status = ? "
                    "AND lease_expires_at > ? AND company_uuid = ? AND reuse_key = ? LIMIT 1",
                    [model_id, processing, stamp, own["company_uuid"], own["reuse_key"]],
                ).fetchone()
                if duplicate is not None:
                    return AsrTaskStartResultEnum.DUPLICATE
            if self._start(conn, task_id, worker_id, now).rowcount == 1:
                return AsrTaskStartResultEnum.STARTED
            return AsrTaskStartResultEnum.GONE

        return await self._db.run(lambda conn: _transaction(conn, work))

    async def finish_if_processing(
        self, task_id: str, *, worker_id: str, outcome: AsrTaskOutcome, now: datetime
    ) -> bool:
        usage = outcome.usage if outcome.status is AsrTaskStatusEnum.COMPLETED else None
        sql = (
            "UPDATE asr_task SET status = ?, result = ?, error_message = ?, error_code = ?, "
            "audio_seconds = ?, usage = ?, finished_at = ? "
            "WHERE task_id = ? AND worker_id = ? AND status = ?"
        )
        params = [
            outcome.status.value,
            _result_to_json(outcome.result),
            _clip(outcome.error_message),
            outcome.error_code,
            outcome.audio_seconds,
            _usage_to_json(usage),
            db_time(now),
            task_id,
            worker_id,
            AsrTaskStatusEnum.PROCESSING.value,
        ]

        def work(conn: sqlite3.Connection) -> sqlite3.Row | None:
            if conn.execute(sql, params).rowcount != 1:
                return None
            return conn.execute("SELECT * FROM asr_task WHERE task_id = ?", [task_id]).fetchone()

        row = await self._db.run(lambda conn: _transaction(conn, work))
        if row is None:
            return False
        await self._record_usage([row])
        return True

    async def renew_leases(
        self, task_ids: Sequence[str], *, worker_id: str, lease_expires_at: datetime
    ) -> set[str]:
        unique = sorted(set(task_ids))
        stamp = db_time(lease_expires_at)

        def work(conn: sqlite3.Connection) -> set[str]:
            renewed: set[str] = set()
            for start in range(0, len(unique), ASR_TASK_LEASE_RENEW_CHUNK_SIZE):
                chunk = unique[start : start + ASR_TASK_LEASE_RENEW_CHUNK_SIZE]
                marks = ", ".join("?" for _ in chunk)
                where = f"worker_id = ? AND finished_at IS NULL AND task_id IN ({marks})"
                rows = conn.execute(
                    f"SELECT task_id FROM asr_task WHERE {where}", [worker_id, *chunk]
                ).fetchall()
                conn.execute(
                    f"UPDATE asr_task SET lease_expires_at = ? WHERE {where}",
                    [stamp, worker_id, *chunk],
                )
                renewed.update(row["task_id"] for row in rows)
            return renewed

        if not unique:
            return set()
        return await self._db.run(lambda conn: _transaction(conn, work))

    async def fail_expired_leases(
        self, *, now: datetime, error_code: str, error: str
    ) -> list[AsrTask]:
        return await self._fail_active(
            "lease_expires_at < ?", [db_time(now)], now=now, error_code=error_code, error=error
        )

    async def fail_owned_active(
        self, *, worker_id: str, now: datetime, error_code: str, error: str
    ) -> list[AsrTask]:
        return await self._fail_active(
            "worker_id = ?", [worker_id], now=now, error_code=error_code, error=error
        )

    async def _fail_active(
        self,
        condition: str,
        params: list[Any],
        *,
        now: datetime,
        error_code: str,
        error: str,
    ) -> list[AsrTask]:
        where = f"status IN (?, ?) AND {condition}"
        where_params = [*_ACTIVE, *params]

        def work(conn: sqlite3.Connection) -> list[sqlite3.Row]:
            ids = [
                row["task_id"]
                for row in conn.execute(f"SELECT task_id FROM asr_task WHERE {where}", where_params)
            ]
            if not ids:
                return []
            conn.execute(
                f"UPDATE asr_task SET status = ?, error_message = ?, error_code = ?, finished_at = ? "
                f"WHERE {where}",
                [
                    AsrTaskStatusEnum.FAILED.value,
                    _clip(error),
                    error_code,
                    db_time(now),
                    *where_params,
                ],
            )
            marks = ", ".join("?" for _ in ids)
            return conn.execute(
                f"SELECT * FROM asr_task WHERE task_id IN ({marks})", ids
            ).fetchall()

        rows = await self._db.run(lambda conn: _transaction(conn, work))
        await self._record_usage(rows)
        return [_to_domain(row) for row in rows]

    # ----- retention -----

    async def purge_finished_before(self, cutoff: datetime) -> int:
        """Delete tasks finished before ``cutoff``; active tasks are never touched."""
        cursor = await self._db.run(
            lambda conn: conn.execute(
                "DELETE FROM asr_task WHERE finished_at IS NOT NULL AND finished_at < ?",
                [db_time(cutoff)],
            )
        )
        return int(cursor.rowcount)

    # ----- usage ledger -----

    async def _record_usage(self, rows: Sequence[sqlite3.Row]) -> None:
        config = self._config_store.current
        if not config.server.usage_log:
            return
        for row in rows:
            usage_row = _usage_row(row, config.model(row["model_id"]))
            if usage_row is None:
                continue
            try:
                await self._usage_store.insert(usage_row)
            except sqlite3.Error:
                logger.exception("usage_record insert failed asr task_id=%s", row["task_id"])


def _usage_row(row: sqlite3.Row, model: LiteModelEntry | None) -> UsageRow | None:
    status = AsrTaskStatusEnum(row["status"])
    if status not in _RECORDED_STATUSES:
        return None
    seconds = row["audio_seconds"]
    started, finished = row["started_at"], row["finished_at"]
    duration_ms = None
    if started is not None and finished is not None:
        delta = _from_db_time(finished) - _from_db_time(started)
        duration_ms = max(0, int(delta.total_seconds() * 1000))
    completed = status is AsrTaskStatusEnum.COMPLETED
    return UsageRow(
        modality=MODALITY_VOICE,
        endpoint=USAGE_ENDPOINT_ASR,
        model_id=row["model_id"],
        provider_id=model.provider if model is not None else None,
        outcome=USAGE_OUTCOME_SUCCESS if completed else USAGE_OUTCOME_ERROR,
        created_at=utc_timestamp(_from_db_time(finished)) if finished else utc_timestamp(),
        request_id=row["request_id"],
        trace_id=row["trace_id"],
        conversation_id=row["conversation_id"],
        purpose=row["purpose"],
        quantity=None
        if seconds is None
        else format(Decimal(str(seconds)).quantize(_SECONDS_QUANTUM), "f"),
        quantity_unit=None if seconds is None else USAGE_QUANTITY_UNIT_SECOND,
        error_code=None if completed else row["error_code"],
        duration_ms=duration_ms,
    )


__all__ = [
    "USAGE_QUANTITY_UNIT_SECOND",
    "LiteAsrTaskRepository",
    "db_time",
]
