"""Durable, authoritative checkpoints for cross-request Harness resume."""

from __future__ import annotations

import json
import logging
import sqlite3
from pathlib import Path
from typing import Any

from app.agent.harness_protocol import (
    HARNESS_RESUME_MAX_JSON_CHARS,
    build_resume_snapshot,
    normalize_resume_snapshot,
)

logger = logging.getLogger(__name__)

HARNESS_DB_FILE = "harness_state.db"
HARNESS_SCHEMA_VERSION = 1


class HarnessRevisionConflict(RuntimeError):
    """The caller attempted to overwrite a newer durable snapshot."""


def _db_path() -> Path | None:
    from app.config import config

    base = config.user_root or config.cache_dir
    if not base:
        return None
    try:
        directory = Path(base).expanduser()
        directory.mkdir(parents=True, exist_ok=True)
        return directory / HARNESS_DB_FILE
    except OSError:
        logger.exception("Could not resolve Harness state directory under %s", base)
        return None


def _connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(path), timeout=5.0, isolation_level=None)
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=FULL")
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        row = conn.execute("SELECT value FROM app_meta WHERE key = 'schema_version'").fetchone()
        version = int(row[0]) if row else 0
        if version > HARNESS_SCHEMA_VERSION:
            raise RuntimeError(f"harness_state.db schema {version} is newer than supported {HARNESS_SCHEMA_VERSION}")
        conn.execute(
            "CREATE TABLE IF NOT EXISTS harness_resume_state ("
            "thread_id TEXT NOT NULL, plan_id TEXT NOT NULL, revision INTEGER NOT NULL, "
            "lifecycle TEXT NOT NULL, snapshot TEXT NOT NULL, updated_at REAL NOT NULL, "
            "PRIMARY KEY (thread_id, plan_id))"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_harness_resume_active "
            "ON harness_resume_state(thread_id, lifecycle, updated_at DESC)"
        )
        conn.execute(
            "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('schema_version', ?)",
            (str(HARNESS_SCHEMA_VERSION),),
        )
        conn.commit()
        return conn
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        conn.close()
        raise


def save_state_cas(
    state: dict[str, Any],
    *,
    thread_id: str,
    expected_revision: int | None,
    lifecycle: str = "active",
) -> dict[str, Any]:
    """Persist a state projection atomically and return its new snapshot."""
    path = _db_path()
    if path is None:
        raise RuntimeError("Harness durable state directory is unavailable")
    plan_id = str(state.get("plan_id") or "")
    if not thread_id or not plan_id:
        raise ValueError("Harness snapshot requires thread_id and plan_id")
    conn = _connect(path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT revision FROM harness_resume_state WHERE thread_id = ? AND plan_id = ?",
            (thread_id, plan_id),
        ).fetchone()
        current_revision = int(row[0]) if row else 0
        if expected_revision is not None and current_revision != int(expected_revision):
            conn.rollback()
            raise HarnessRevisionConflict(
                f"stale Harness revision: expected {expected_revision}, current {current_revision}"
            )
        revision = current_revision + 1
        snapshot = build_resume_snapshot(
            state,
            thread_id=thread_id,
            revision=revision,
            lifecycle=lifecycle,
        )
        payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
        if len(payload) > HARNESS_RESUME_MAX_JSON_CHARS:
            conn.rollback()
            raise ValueError("Harness resume snapshot exceeds the durable size limit")
        conn.execute(
            """
            INSERT INTO harness_resume_state
                (thread_id, plan_id, revision, lifecycle, snapshot, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(thread_id, plan_id) DO UPDATE SET
                revision = excluded.revision,
                lifecycle = excluded.lifecycle,
                snapshot = excluded.snapshot,
                updated_at = excluded.updated_at
            """,
            (
                thread_id,
                plan_id,
                revision,
                lifecycle,
                payload,
                float(snapshot["updated_at"]),
            ),
        )
        conn.commit()
        return snapshot
    except Exception:
        if conn.in_transaction:
            conn.rollback()
        raise
    finally:
        conn.close()


def load_active(thread_id: str, plan_id: str = "") -> dict[str, Any] | None:
    """Load the newest active snapshot for a thread, optionally by plan id."""
    path = _db_path()
    if not thread_id or path is None or not path.exists():
        return None
    conn = _connect(path)
    try:
        if plan_id:
            row = conn.execute(
                """
                SELECT snapshot FROM harness_resume_state
                WHERE thread_id = ? AND plan_id = ? AND lifecycle = 'active'
                LIMIT 1
                """,
                (thread_id, plan_id),
            ).fetchone()
        else:
            row = conn.execute(
                """
                SELECT snapshot FROM harness_resume_state
                WHERE thread_id = ? AND lifecycle = 'active'
                ORDER BY updated_at DESC LIMIT 1
                """,
                (thread_id,),
            ).fetchone()
        if not row:
            return None
        return normalize_resume_snapshot(
            json.loads(str(row[0])),
            expected_thread_id=thread_id,
            expected_plan_id=plan_id,
        )
    finally:
        conn.close()


def mark_lifecycle(
    *,
    thread_id: str,
    plan_id: str,
    lifecycle: str,
    expected_revision: int | None = None,
) -> dict[str, Any]:
    if lifecycle not in {"completed", "abandoned"}:
        raise ValueError(f"Unsupported terminal Harness lifecycle: {lifecycle}")
    snapshot = load_active(thread_id, plan_id)
    if snapshot is None:
        raise LookupError("No active Harness snapshot found")
    state = dict(snapshot)
    state["harness_revision"] = snapshot["revision"]
    return save_state_cas(
        state,
        thread_id=thread_id,
        expected_revision=expected_revision if expected_revision is not None else int(snapshot["revision"]),
        lifecycle=lifecycle,
    )


def public_snapshot(snapshot: dict[str, Any] | None) -> dict[str, Any] | None:
    """Return the non-sensitive UI projection of a durable snapshot."""
    if snapshot is None:
        return None
    todos = snapshot.get("plan_todos") or []
    execution_todos = snapshot.get("execution_todos") or {}
    index = int(snapshot.get("current_todo_index") or 0)
    current = todos[index] if 0 <= index < len(todos) else None
    current_id = current.get("id") if isinstance(current, dict) else ""
    return {
        "schema_version": snapshot.get("schema_version"),
        "thread_id": snapshot.get("thread_id"),
        "plan_id": snapshot.get("plan_id"),
        "revision": snapshot.get("revision"),
        "lifecycle": snapshot.get("lifecycle"),
        "resumable": snapshot.get("lifecycle") == "active",
        "current_todo_index": index,
        "current_todo_id": current_id,
        "current_todo_status": current.get("status") if isinstance(current, dict) else "",
        "current_execution_todos": execution_todos.get(str(current_id or ""), []),
        "updated_at": snapshot.get("updated_at"),
    }


__all__ = [
    "HarnessRevisionConflict",
    "load_active",
    "mark_lifecycle",
    "public_snapshot",
    "save_state_cas",
]
