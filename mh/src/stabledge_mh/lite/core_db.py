"""``<data-dir>/data/core.db``: the core's only database (SQLite, stdlib ``sqlite3``).

Schema versions are tracked with ``PRAGMA user_version``; each step in
:data:`_MIGRATIONS` runs once, in order, inside a transaction. Calls run in a
worker thread (:func:`asyncio.to_thread`) behind one lock, which is plenty
for a single-user local process and keeps the event loop free.
"""

from __future__ import annotations

import asyncio
import sqlite3
import threading
from collections.abc import Callable
from pathlib import Path
from typing import TypeVar

T = TypeVar("T")

_SCHEMA_V1 = (
    """
    CREATE TABLE usage_record (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        request_id TEXT,
        trace_id TEXT,
        modality TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        model_id TEXT NOT NULL,
        provider_id TEXT,
        conversation_id TEXT,
        purpose TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
        quantity TEXT,
        quantity_unit TEXT,
        pricing_status TEXT NOT NULL,
        pricing_source TEXT,
        currency TEXT,
        amount TEXT,
        price_snapshot TEXT,
        partial INTEGER NOT NULL DEFAULT 0,
        outcome TEXT NOT NULL,
        error_code TEXT,
        duration_ms INTEGER
    )
    """,
    "CREATE INDEX ix_usage_record_created ON usage_record (created_at, id)",
    "CREATE INDEX ix_usage_record_model ON usage_record (model_id, created_at)",
    "CREATE INDEX ix_usage_record_conversation ON usage_record (conversation_id, created_at)",
    """
    CREATE TABLE uploaded_file (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        request_id TEXT,
        trace_id TEXT,
        filename TEXT NOT NULL,
        content_type TEXT,
        bytes INTEGER NOT NULL,
        rel_path TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'upload'
    )
    """,
    "CREATE INDEX ix_uploaded_file_created ON uploaded_file (created_at)",
)

# Speech recognition tasks (batch 3). Times are UTC text with microseconds
# (``2026-12-08T03:04:05.678901Z``), so text order equals time order.
_SCHEMA_V2 = (
    """
    CREATE TABLE asr_task (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL UNIQUE,
        task_type TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        user_uuid TEXT NOT NULL,
        company_uuid TEXT NOT NULL,
        caller_service TEXT NOT NULL,
        trace_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        reuse_key TEXT,
        worker_id TEXT NOT NULL,
        lease_expires_at TEXT NOT NULL,
        result TEXT,
        error_message TEXT,
        error_code TEXT,
        audio_seconds REAL,
        usage TEXT,
        conversation_id TEXT,
        purpose TEXT
    )
    """,
    "CREATE INDEX ix_asr_task_company_created ON asr_task (company_uuid, created_at)",
    "CREATE INDEX ix_asr_task_model_status ON asr_task (model_id, status)",
    "CREATE INDEX ix_asr_task_reuse ON asr_task (reuse_key, finished_at)",
    "CREATE INDEX ix_asr_task_finished ON asr_task (finished_at)",
)

# Image and video tasks (batch 4). The whole domain row is kept as JSON in
# ``body``; the columns beside it are copies used for lookups, uniqueness and
# the retention sweep. Times are epoch milliseconds like the domain models.
_SCHEMA_V3 = (
    """
    CREATE TABLE image_task (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        model_id TEXT NOT NULL,
        caller_service TEXT NOT NULL,
        idempotency_key TEXT,
        created_ms INTEGER NOT NULL,
        started_ms INTEGER,
        finished_ms INTEGER,
        conversation_id TEXT,
        purpose TEXT,
        body TEXT NOT NULL
    )
    """,
    "CREATE UNIQUE INDEX ux_image_task_idempotency ON image_task (caller_service, idempotency_key)"
    " WHERE idempotency_key IS NOT NULL",
    "CREATE INDEX ix_image_task_status_model ON image_task (status, model_id)",
    "CREATE INDEX ix_image_task_finished ON image_task (finished_ms)",
    """
    CREATE TABLE video_task (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL,
        model_id TEXT NOT NULL,
        caller_service TEXT NOT NULL,
        idempotency_key TEXT,
        provider_task_id TEXT,
        created_ms INTEGER NOT NULL,
        next_poll_ms INTEGER,
        finished_ms INTEGER,
        conversation_id TEXT,
        purpose TEXT,
        body TEXT NOT NULL
    )
    """,
    "CREATE UNIQUE INDEX ux_video_task_idempotency ON video_task (caller_service, idempotency_key)"
    " WHERE idempotency_key IS NOT NULL",
    "CREATE INDEX ix_video_task_status_poll ON video_task (status, next_poll_ms)",
    "CREATE INDEX ix_video_task_provider_task ON video_task (provider_task_id)",
    "CREATE INDEX ix_video_task_finished ON video_task (finished_ms)",
)

# Index i holds the statements that move the schema from version i to i + 1.
_MIGRATIONS: tuple[tuple[str, ...], ...] = (_SCHEMA_V1, _SCHEMA_V2, _SCHEMA_V3)
CORE_DB_SCHEMA_VERSION = len(_MIGRATIONS)

# Nullable columns added to existing tables without bumping ``user_version``,
# so an older core still opens the file (it never names them; its rows leave
# them NULL). Readers must treat NULL as "written before the column existed".
# (table, column, SQL type)
_ADDITIVE_COLUMNS: tuple[tuple[str, str, str], ...] = (
    # Me P-030: every token of the call counted once, computed when written.
    ("usage_record", "total_tokens", "INTEGER"),
    # Part of cache_creation_input_tokens written with the 1h duration.
    ("usage_record", "cache_creation_1h_input_tokens", "INTEGER"),
    # 1 = the upstream usage carried a cache field, 0 = it carried none.
    ("usage_record", "cache_reported", "INTEGER"),
    # Names at write time, so deleted models / providers keep a label.
    ("usage_record", "model_display_name", "TEXT"),
    ("usage_record", "provider_display_name", "TEXT"),
    # Config revision the row was written under; upstream requests of the call.
    ("usage_record", "config_revision", "TEXT"),
    ("usage_record", "upstream_attempts", "INTEGER"),
)


class CoreDatabaseVersionError(Exception):
    """The file was written by a newer core (downgrade is not supported)."""


class CoreDatabase:
    def __init__(self, path: Path) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._conn: sqlite3.Connection | None = None

    def open(self) -> None:
        conn = sqlite3.connect(
            str(self._path), check_same_thread=False, isolation_level=None, timeout=30
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("PRAGMA foreign_keys=ON")
        try:
            self._migrate(conn)
        except BaseException:
            conn.close()  # release the file (a newer-core db stays untouched)
            raise
        self._conn = conn

    def close(self) -> None:
        with self._lock:
            if self._conn is not None:
                self._conn.close()
                self._conn = None

    @staticmethod
    def _migrate(conn: sqlite3.Connection) -> None:
        version = int(conn.execute("PRAGMA user_version").fetchone()[0])
        if version > CORE_DB_SCHEMA_VERSION:
            raise CoreDatabaseVersionError(
                f"core.db schema {version} is newer than this core ({CORE_DB_SCHEMA_VERSION})"
            )
        for target in range(version, CORE_DB_SCHEMA_VERSION):
            conn.execute("BEGIN IMMEDIATE")
            try:
                for statement in _MIGRATIONS[target]:
                    conn.execute(statement)
                conn.execute(f"PRAGMA user_version = {target + 1}")
                conn.execute("COMMIT")
            except BaseException:
                conn.execute("ROLLBACK")
                raise
        for table, column, sql_type in _ADDITIVE_COLUMNS:
            existing = {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
            if column not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}")

    def call(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        """Run ``fn`` with the connection, serialized (blocking)."""
        with self._lock:
            if self._conn is None:
                raise RuntimeError("core.db is not open")
            return fn(self._conn)

    async def run(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        """Run ``fn`` in a worker thread."""
        return await asyncio.to_thread(self.call, fn)

    async def run_in_transaction(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        """Like :meth:`run`, with ``fn``'s statements in one ``BEGIN IMMEDIATE`` transaction."""

        def work(conn: sqlite3.Connection) -> T:
            conn.execute("BEGIN IMMEDIATE")
            try:
                result = fn(conn)
            except BaseException:
                conn.execute("ROLLBACK")
                raise
            conn.execute("COMMIT")
            return result

        return await self.run(work)


__all__ = ["CORE_DB_SCHEMA_VERSION", "CoreDatabase", "CoreDatabaseVersionError"]
