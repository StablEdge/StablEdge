"""Persistence for encoded image payload metadata and cache files."""

from __future__ import annotations

import logging
import sqlite3
import time
from pathlib import Path
from typing import TYPE_CHECKING

from app.agent.context.usage_log import USAGE_DB_FILE
from app.config import config

from .contracts import ImageAttachment
from .image_path_guard import image_path_in_scope

if TYPE_CHECKING:
    from .image_payload_store import _EncodeResult

logger = logging.getLogger(__name__)

IMAGE_CACHE_DIRNAME = "image_payloads"
B64_FILE_SUFFIX = ".b64"
IMAGE_PAYLOAD_TABLE = "llm_image_payload"
MAX_IMAGE_PAYLOAD_ROWS = 20_000

STATUS_OK = "ok"
STATUS_CACHED = "cached"
STATUS_SKIPPED = "skipped"

SKIP_NOT_A_FILE = "not_a_file"
SKIP_READ_ERROR = "read_error"
SKIP_OVER_BUDGET = "over_budget"

_JPEG_DATA_URL_PREFIX = "data:image/jpeg;base64,"
_CREATE_IMAGE_TABLE = f"""
CREATE TABLE IF NOT EXISTS {IMAGE_PAYLOAD_TABLE} (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    thread_id TEXT NOT NULL DEFAULT '',
    stream_id TEXT NOT NULL DEFAULT '',
    model_key TEXT NOT NULL DEFAULT '',
    source_path TEXT NOT NULL DEFAULT '',
    source_name TEXT NOT NULL DEFAULT '',
    source_mime TEXT NOT NULL DEFAULT '',
    source_size_bytes INTEGER NOT NULL DEFAULT 0,
    source_sha256 TEXT NOT NULL DEFAULT '',
    original_width INTEGER NOT NULL DEFAULT 0,
    original_height INTEGER NOT NULL DEFAULT 0,
    encoded_mime TEXT NOT NULL DEFAULT '',
    encoded_width INTEGER NOT NULL DEFAULT 0,
    encoded_height INTEGER NOT NULL DEFAULT 0,
    base64_size_bytes INTEGER NOT NULL DEFAULT 0,
    base64_path TEXT NOT NULL DEFAULT '',
    data_url_prefix TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    skip_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_{IMAGE_PAYLOAD_TABLE}_thread
ON {IMAGE_PAYLOAD_TABLE}(thread_id, ts);
CREATE INDEX IF NOT EXISTS idx_{IMAGE_PAYLOAD_TABLE}_sha
ON {IMAGE_PAYLOAD_TABLE}(source_sha256);
"""


def image_cache_dir(thread_id: str) -> Path | None:
    """Resolve the request-scoped payload cache directory."""
    base = config.user_root or config.cache_dir
    if not base:
        return None
    try:
        directory = Path(base).expanduser() / IMAGE_CACHE_DIRNAME / (thread_id or "_")
        directory.mkdir(parents=True, exist_ok=True)
        return directory
    except OSError:
        logger.debug("Could not create image cache dir under %s", base, exc_info=True)
        return None


def _usage_db_path() -> Path | None:
    base = config.user_root or config.cache_dir
    if not base:
        return None
    try:
        directory = Path(base).expanduser()
        directory.mkdir(parents=True, exist_ok=True)
        return directory / USAGE_DB_FILE
    except OSError:
        logger.debug("Could not resolve usage db dir under %s", base, exc_info=True)
        return None


def record_payload(
    *,
    thread_id: str,
    stream_id: str,
    model_key: str,
    att: ImageAttachment,
    source_size_bytes: int,
    source_sha256: str,
    original_width: int,
    original_height: int,
    encoded: _EncodeResult | None,
    base64_path: str,
    status: str,
    skip_reason: str = "",
) -> None:
    """Store metadata only; base64 content remains in its cache file."""
    db_path = _usage_db_path()
    if db_path is None:
        return
    row = (
        time.time(),
        thread_id or "",
        stream_id or "",
        model_key or "",
        att.path or "",
        att.name or "",
        att.mime_type or "",
        int(source_size_bytes),
        source_sha256 or "",
        int(original_width),
        int(original_height),
        encoded.encoded_mime if encoded else "",
        encoded.encoded_width if encoded else 0,
        encoded.encoded_height if encoded else 0,
        len(encoded.b64) if encoded else 0,
        base64_path or "",
        _JPEG_DATA_URL_PREFIX if encoded and encoded.encoded_mime == "image/jpeg" else "",
        status,
        skip_reason,
    )
    try:
        conn = sqlite3.connect(str(db_path), timeout=2.0)
        try:
            # llm_image_payload shares llm_usage.db and therefore must honor the same
            # schema-version fail-closed gate before adding or writing its own table.
            from app.agent.context.usage_log import _ensure_usage_schema

            _ensure_usage_schema(conn)
            conn.execute("BEGIN IMMEDIATE")
            for statement in _CREATE_IMAGE_TABLE.split(";"):
                if statement.strip():
                    conn.execute(statement)
            conn.execute(
                f"INSERT INTO {IMAGE_PAYLOAD_TABLE} ("
                "ts, thread_id, stream_id, model_key, source_path, source_name, "
                "source_mime, source_size_bytes, source_sha256, original_width, "
                "original_height, encoded_mime, encoded_width, encoded_height, "
                "base64_size_bytes, base64_path, data_url_prefix, status, skip_reason"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                row,
            )
            conn.execute(
                f"DELETE FROM {IMAGE_PAYLOAD_TABLE} WHERE id NOT IN ("
                f"SELECT id FROM {IMAGE_PAYLOAD_TABLE} ORDER BY id DESC LIMIT ?)",
                (MAX_IMAGE_PAYLOAD_ROWS,),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()
    except Exception:
        logger.debug("Failed to record %s", IMAGE_PAYLOAD_TABLE, exc_info=True)


def _first_cached_row(att: ImageAttachment, *, thread_id: str, log: logging.Logger) -> tuple | None:
    """``(base64_path, base64_size_bytes)`` of the first successful payload row; metadata only.

    Q161⑧: every cache read funnels through here, so the path guard sits here. A path outside the
    host-issued roots returns None before the mapping is queried or any cache file is opened.
    """
    if not att.path or not image_path_in_scope(att.path):
        return None
    db_path = _usage_db_path()
    if db_path is None or not db_path.is_file():
        return None
    try:
        conn = sqlite3.connect(str(db_path), timeout=2.0)
        try:
            return conn.execute(
                f"SELECT base64_path, base64_size_bytes FROM {IMAGE_PAYLOAD_TABLE} "
                "WHERE thread_id = ? AND source_path = ? "
                "AND status IN (?, ?) AND base64_path <> '' "
                "ORDER BY id ASC LIMIT 1",
                (thread_id or "", att.path, STATUS_OK, STATUS_CACHED),
            ).fetchone()
        finally:
            conn.close()
    except Exception:
        log.debug("Failed to query cached image payload mapping")
        return None


def first_cached_payload_size(att: ImageAttachment, *, thread_id: str) -> int | None:
    """Base64 size of the payload ``first_cached_data_url`` would return, read from metadata only.

    Lets callers decide "does not fit" before reading the cache file; None when unknown.
    """
    row = _first_cached_row(att, thread_id=thread_id, log=logger)
    return int(row[1]) if row and row[0] and row[1] else None


def first_cached_data_url(
    att: ImageAttachment,
    *,
    thread_id: str,
    log: logging.Logger = logger,
) -> str | None:
    """Recover the first successful stable payload for an attachment path."""
    row = _first_cached_row(att, thread_id=thread_id, log=log)
    if not row or not row[0]:
        return None
    try:
        cached = Path(str(row[0])).read_text(encoding="ascii").strip()
    except OSError:
        log.debug("Failed to read mapped image payload cache")
        return None
    return cached or None
