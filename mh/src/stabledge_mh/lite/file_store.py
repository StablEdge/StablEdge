"""Local file storage replacing OSS (§5 / item 5 of §9).

* :class:`LocalObjectStorage` implements ``ObjectStorage.put_object`` by
  writing below ``<data-dir>/files/``.
* :class:`SqliteUploadedFileRepository` implements
  ``GatewayUploadedFileRepository`` on ``core.db``. The returned
  ``storage_url`` is the core's own ``/v1/files/{id}/content`` route
  (call token), never a filesystem path.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath

from stabledge_mh.domain.models.object_storage import StoredObject
from stabledge_mh.lite.constants import LITE_FILE_CONTENT_ROUTE_TEMPLATE
from stabledge_mh.lite.core_db import CoreDatabase
from stabledge_mh.lite.usage_store import utc_timestamp
from stabledge_mh.repo.gateway_uploaded_file_repository import (
    GatewayUploadedFileCreate,
    GatewayUploadedFileRecord,
)

LOCAL_BUCKET_NAME = "local"
FILE_KIND_UPLOAD = "upload"
EXTRA_CONFIG_OBJECT_KEY = "object_key"


class UnsafeObjectKeyError(ValueError):
    """The object key would escape the files directory."""


def file_content_url(file_id: str) -> str:
    return LITE_FILE_CONTENT_ROUTE_TEMPLATE.format(file_id=file_id)


_UNSAFE_NAME_CHARS = frozenset('<>:"|?*\\')


def sanitize_object_key(object_key: str) -> str:
    """Replace characters Windows refuses in file names; keep the ``/`` structure."""
    return "".join("_" if ch in _UNSAFE_NAME_CHARS or ord(ch) < 32 else ch for ch in object_key)


def resolve_under(root: Path, object_key: str) -> Path:
    """Map a ``/``-separated key to a path inside ``root`` (no ``..``, no absolute parts)."""
    parts = PurePosixPath(object_key).parts
    if (
        not parts
        or object_key.startswith("/")
        or any(part in {"", ".", ".."} or set(part) & _UNSAFE_NAME_CHARS for part in parts)
    ):
        raise UnsafeObjectKeyError(f"unsafe object key: {object_key!r}")
    target = root.joinpath(*parts).resolve()
    if not target.is_relative_to(root.resolve()):
        raise UnsafeObjectKeyError(f"unsafe object key: {object_key!r}")
    return target


class LocalObjectStorage:
    def __init__(self, root: Path) -> None:
        self._root = root

    @property
    def root(self) -> Path:
        return self._root

    async def put_object(
        self,
        *,
        object_key: str,
        content: bytes,
        content_type: str | None,
    ) -> StoredObject:
        safe_key = sanitize_object_key(object_key)
        target = resolve_under(self._root, safe_key)
        await asyncio.to_thread(_atomic_write, target, content)
        return StoredObject(
            storage_url=safe_key,
            bucket=LOCAL_BUCKET_NAME,
            object_key=safe_key,
        )

    def path_for(self, object_key: str) -> Path:
        return resolve_under(self._root, object_key)


def _atomic_write(target: Path, content: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".upload.", dir=str(target.parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(content)
        os.replace(tmp_name, target)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


@dataclass(frozen=True, slots=True)
class StoredFile:
    id: str
    filename: str
    content_type: str | None
    bytes: int
    rel_path: str


class SqliteUploadedFileRepository:
    def __init__(self, db: CoreDatabase) -> None:
        self._db = db

    async def register(
        self,
        *,
        file_id: str,
        filename: str,
        content_type: str | None,
        file_bytes: int,
        rel_path: str,
        kind: str,
        request_id: str | None,
        trace_id: str | None,
    ) -> None:
        """Insert one row for a file already written below the files directory."""
        params = (
            file_id,
            utc_timestamp(),
            request_id,
            trace_id,
            filename,
            content_type,
            file_bytes,
            rel_path,
            kind,
        )
        await self._db.run(
            lambda conn: conn.execute(
                "INSERT INTO uploaded_file (id, created_at, request_id, trace_id, filename,"
                " content_type, bytes, rel_path, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params,
            )
        )

    async def create(self, record: GatewayUploadedFileCreate) -> GatewayUploadedFileRecord:
        object_key = str(record.extra_config.get(EXTRA_CONFIG_OBJECT_KEY) or record.storage_url)
        params = (
            record.uuid,
            utc_timestamp(),
            record.request_id,
            record.trace_id,
            record.filename,
            record.content_type,
            record.file_bytes,
            object_key,
            FILE_KIND_UPLOAD,
        )
        await self._db.run(
            lambda conn: conn.execute(
                "INSERT INTO uploaded_file (id, created_at, request_id, trace_id, filename,"
                " content_type, bytes, rel_path, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                params,
            )
        )
        return GatewayUploadedFileRecord(
            uuid=record.uuid,
            storage_url=file_content_url(record.uuid),
            filename=record.filename,
            file_bytes=record.file_bytes,
            content_type=record.content_type,
            extra_config={EXTRA_CONFIG_OBJECT_KEY: object_key},
        )

    async def get(self, file_id: str) -> StoredFile | None:
        row = await self._db.run(
            lambda conn: conn.execute(
                "SELECT id, filename, content_type, bytes, rel_path FROM uploaded_file WHERE id = ?",
                (file_id,),
            ).fetchone()
        )
        if row is None:
            return None
        return StoredFile(
            id=str(row["id"]),
            filename=str(row["filename"]),
            content_type=row["content_type"],
            bytes=int(row["bytes"]),
            rel_path=str(row["rel_path"]),
        )

    async def purge_older_than(self, days: int, storage: LocalObjectStorage) -> int:
        """Delete rows and files older than ``days`` (retention sweep)."""
        cutoff = utc_timestamp(datetime.now(timezone.utc) - timedelta(days=days))
        rows = await self._db.run(
            lambda conn: conn.execute(
                "SELECT id, rel_path FROM uploaded_file WHERE created_at < ?", (cutoff,)
            ).fetchall()
        )
        for row in rows:
            try:
                path = storage.path_for(str(row["rel_path"]))
                await asyncio.to_thread(path.unlink, True)
            except (UnsafeObjectKeyError, OSError):
                pass
        if rows:
            ids = [str(row["id"]) for row in rows]
            await self._db.run(
                lambda conn: conn.executemany(
                    "DELETE FROM uploaded_file WHERE id = ?", [(i,) for i in ids]
                )
            )
        return len(rows)

    async def delete(self, file_id: str, storage: LocalObjectStorage) -> bool:
        """Delete one file and its row (``DELETE /v1/files/{id}``); ``False`` if unknown."""
        stored = await self.get(file_id)
        if stored is None:
            return False
        try:
            path = storage.path_for(stored.rel_path)
            await asyncio.to_thread(path.unlink, True)
        except (UnsafeObjectKeyError, OSError):
            pass
        removed = await self._db.run(
            lambda conn: conn.execute("DELETE FROM uploaded_file WHERE id = ?", (file_id,)).rowcount
        )
        return bool(removed)


__all__ = [
    "LocalObjectStorage",
    "SqliteUploadedFileRepository",
    "StoredFile",
    "UnsafeObjectKeyError",
    "file_content_url",
    "resolve_under",
]
