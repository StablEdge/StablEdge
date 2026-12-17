"""Local files of the image / video surface (alignment draft §11.4 five / six).

* :class:`ReferenceInliner` turns ``/v1/files/{id}/content`` references into
  ``data:`` URLs for the upstream. Sizes are checked from the file system
  before anything is read; the file is read in chunks and base64-encoded
  chunk by chunk; the content must start like an image. ``http(s)`` and
  ``data:image/...`` references pass through unchanged.
* :meth:`ReferenceInliner.store_data_images` (in-process callers) stores
  ``data:image/...;base64`` references as local reference files at submit, so
  the limits apply before a task exists and task rows never hold base64.
* :class:`ResultFileWriter` stores upstream results (base64 or URL) below
  ``<data-dir>/files/results/`` and registers them as files, so responses
  only carry ``/v1/files/{id}/content``. URL downloads stream to a temporary
  file and stop as soon as the limit is passed.

Limits and error codes come from :mod:`app.lite.constants`; reference errors
are :class:`LiteHttpError` (the request is refused), result errors are
:class:`ResultFileError` (the task fails with that code).
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import logging
import os
import re
import tempfile
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO

import httpx

from stabledge_mh.lite.constants import (
    FILE_KIND_IMAGE_REFERENCE,
    LITE_FILE_NOT_FOUND,
    LOCAL_VIDEO_REFERENCE_UNSUPPORTED,
    MEDIA_CHUNK_BYTES,
    REFERENCE_FILE_INVALID,
    REFERENCE_FILE_MAX_BYTES,
    REFERENCE_FILE_TOO_LARGE,
    REFERENCE_TOTAL_MAX_BYTES,
    RESULT_DOWNLOAD_TIMEOUT_SECONDS,
    RESULT_FILE_DOWNLOAD_FAILED,
    RESULT_FILE_TOO_LARGE,
)
from stabledge_mh.lite.errors import LiteHttpError
from stabledge_mh.lite.file_store import (
    LocalObjectStorage,
    SqliteUploadedFileRepository,
    UnsafeObjectKeyError,
    file_content_url,
)

logger = logging.getLogger(__name__)

_HTTP_BAD_REQUEST = 400
_HTTP_NOT_FOUND = 404
_HTTP_PAYLOAD_TOO_LARGE = 413
_SNIFF_BYTES = 16
_REFERENCE_ECHO_MAX_CHARS = 64
_LOCAL_FILE_REF = re.compile(r"^/v1/files/(?P<file_id>[A-Za-z0-9_-]{1,128})/content$")
_REMOTE_PREFIXES = ("http://", "https://")
_DATA_IMAGE_PREFIX = "data:image/"
_DEFAULT_CONTENT_TYPE = "application/octet-stream"
_DATA_PREFIX = "data:"
_BASE64_PARAM = "base64"
_BASE64_GROUP_CHARS = 4
_BASE64_GROUP_BYTES = 3
RESULTS_DIR = "results"
REFERENCES_DIR = "references"

_EXTENSIONS = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "video/quicktime": "mov",
    "video/webm": "webm",
}


def sniff_image_type(head: bytes) -> str | None:
    """MIME type of an image from its first bytes; ``None`` when it is not one we pass on."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    return None


def sniff_video_type(head: bytes) -> str | None:
    if head[4:8] == b"ftyp":
        return "video/quicktime" if head[8:10] == b"qt" else "video/mp4"
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return "video/webm"
    return None


def local_file_id(reference: str) -> str | None:
    """File id of a ``/v1/files/{id}/content`` reference, else ``None``."""
    match = _LOCAL_FILE_REF.match(reference.strip())
    return match.group("file_id") if match else None


def _echo(reference: str) -> str:
    return reference[:_REFERENCE_ECHO_MAX_CHARS]


def _too_large(file_id: str, size: int, limit: int) -> LiteHttpError:
    return LiteHttpError(
        _HTTP_PAYLOAD_TOO_LARGE,
        REFERENCE_FILE_TOO_LARGE,
        f"reference file is larger than {limit} bytes",
        details={"file_id": file_id, "bytes": size, "limit": limit},
    )


def _invalid(message: str, details: dict[str, object]) -> LiteHttpError:
    return LiteHttpError(_HTTP_BAD_REQUEST, REFERENCE_FILE_INVALID, message, details=details)


class _NotAnImage(Exception):
    pass


class _FileGrew(Exception):
    def __init__(self, size: int) -> None:
        super().__init__(size)
        self.size = size


def _read_data_url(path: Path, limit: int) -> str:
    """``data:<mime>;base64,...`` of ``path``; stops once more than ``limit`` bytes were read."""
    with path.open("rb") as handle:
        head = handle.read(_SNIFF_BYTES)
        mime = sniff_image_type(head)
        if mime is None:
            raise _NotAnImage()
        parts = [f"data:{mime};base64,"]
        pending = head
        total = len(head)
        while True:
            chunk = handle.read(MEDIA_CHUNK_BYTES)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise _FileGrew(total)
            pending += chunk
            whole = len(pending) - len(pending) % 3
            parts.append(base64.b64encode(pending[:whole]).decode("ascii"))
            pending = pending[whole:]
        parts.append(base64.b64encode(pending).decode("ascii"))
    return "".join(parts)


def _sniff_file(path: Path) -> str | None:
    with path.open("rb") as handle:
        return sniff_image_type(handle.read(_SNIFF_BYTES))


def is_data_image(reference: str) -> bool:
    return reference[: len(_DATA_IMAGE_PREFIX)].lower() == _DATA_IMAGE_PREFIX


def _data_url_too_large(index: int, size: int, limit: int) -> LiteHttpError:
    return LiteHttpError(
        _HTTP_PAYLOAD_TOO_LARGE,
        REFERENCE_FILE_TOO_LARGE,
        f"reference image is larger than {limit} bytes",
        details={"index": index, "bytes": size, "limit": limit},
    )


def _decode_data_image(reference: str, index: int, limit: int) -> tuple[bytes, str]:
    """Bytes and sniffed MIME of a ``data:image/...;base64,`` reference.

    The decoded size is bounded from the text length before decoding.
    """
    comma = reference.find(",")
    params = reference[len(_DATA_PREFIX) : comma].split(";") if comma > 0 else []
    if not params or params[-1].strip().lower() != _BASE64_PARAM:
        raise _invalid("a data URL reference must be base64 encoded", {"index": index})
    payload = reference[comma + 1 :].strip()
    bound = len(payload) // _BASE64_GROUP_CHARS * _BASE64_GROUP_BYTES
    if bound - payload.count("=", -2) > limit:
        raise _data_url_too_large(index, bound, limit)
    try:
        content = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise _invalid("a data URL reference is not valid base64", {"index": index}) from exc
    if len(content) > limit:
        raise _data_url_too_large(index, len(content), limit)
    mime = sniff_image_type(content[:_SNIFF_BYTES])
    if mime is None:
        raise _invalid("reference image is not a PNG, JPEG, WebP or GIF image", {"index": index})
    return content, mime


class ReferenceInliner:
    """Resolves the reference images of one image / video request."""

    def __init__(
        self,
        files: SqliteUploadedFileRepository,
        storage: LocalObjectStorage,
        *,
        file_limit: int = REFERENCE_FILE_MAX_BYTES,
        total_limit: int = REFERENCE_TOTAL_MAX_BYTES,
    ) -> None:
        self._files = files
        self._storage = storage
        self._file_limit = file_limit
        self._total_limit = total_limit

    async def inline_images(self, references: Sequence[str]) -> list[str]:
        """Same order as ``references``; local files become ``data:`` URLs.

        :raises LiteHttpError: 404 ``FILE_NOT_FOUND``, 413
            ``REFERENCE_FILE_TOO_LARGE`` (one file or the request total),
            400 ``REFERENCE_FILE_INVALID`` (not an image, unknown form).
        """
        resolved: list[str] = []
        used = 0
        for reference in references:
            file_id = local_file_id(reference)
            if file_id is None:
                if reference.startswith(_REMOTE_PREFIXES + (_DATA_IMAGE_PREFIX,)):
                    resolved.append(reference)
                    continue
                raise _invalid(
                    "reference must be /v1/files/{id}/content, an http(s) URL or a data:image URL",
                    {"reference": _echo(reference)},
                )
            path = await self._path(file_id)
            size = (await asyncio.to_thread(path.stat)).st_size
            if size > self._file_limit:
                raise _too_large(file_id, size, self._file_limit)
            if used + size > self._total_limit:
                raise _too_large(file_id, used + size, self._total_limit)
            budget = min(self._file_limit, self._total_limit - used)
            try:
                data_url = await asyncio.to_thread(_read_data_url, path, budget)
            except _NotAnImage as exc:
                raise _invalid(
                    "reference file is not a PNG, JPEG, WebP or GIF image", {"file_id": file_id}
                ) from exc
            except _FileGrew as exc:
                limit = self._file_limit if budget == self._file_limit else self._total_limit
                shown = exc.size if limit == self._file_limit else used + exc.size
                raise _too_large(file_id, shown, limit) from exc
            except OSError as exc:
                raise LiteHttpError(
                    _HTTP_NOT_FOUND,
                    LITE_FILE_NOT_FOUND,
                    "file content is gone",
                    {"file_id": file_id},
                ) from exc
            used += size
            resolved.append(data_url)
        return resolved

    async def check_images(self, references: Sequence[str]) -> None:
        """Submit-time check: form, existence, size and image header; nothing is read whole.

        Same errors as :meth:`inline_images`, which runs again when the task executes.
        """
        used = 0
        for reference in references:
            file_id = local_file_id(reference)
            if file_id is None:
                if reference.startswith(_REMOTE_PREFIXES + (_DATA_IMAGE_PREFIX,)):
                    continue
                raise _invalid(
                    "reference must be /v1/files/{id}/content, an http(s) URL or a data:image URL",
                    {"reference": _echo(reference)},
                )
            path = await self._path(file_id)
            try:
                size = (await asyncio.to_thread(path.stat)).st_size
                mime = await asyncio.to_thread(_sniff_file, path)
            except OSError as exc:
                raise LiteHttpError(
                    _HTTP_NOT_FOUND,
                    LITE_FILE_NOT_FOUND,
                    "file content is gone",
                    {"file_id": file_id},
                ) from exc
            if size > self._file_limit:
                raise _too_large(file_id, size, self._file_limit)
            if used + size > self._total_limit:
                raise _too_large(file_id, used + size, self._total_limit)
            if mime is None:
                raise _invalid(
                    "reference file is not a PNG, JPEG, WebP or GIF image", {"file_id": file_id}
                )
            used += size

    async def store_data_images(
        self,
        references: Sequence[str],
        *,
        request_id: str | None = None,
        trace_id: str | None = None,
    ) -> tuple[list[str], list[str]]:
        """Store each ``data:image`` reference as a local file (kind ``image_reference``).

        Returns the references with those replaced by ``/v1/files/{id}/content``
        (others unchanged, same order) and the stored file ids, which the caller
        passes to :meth:`discard` when the submission fails afterwards. Limits
        are the inliner's (one image, and the total of the stored ones);
        :meth:`check_images` still checks the whole list at submit.

        :raises LiteHttpError: 413 ``REFERENCE_FILE_TOO_LARGE`` / 400
            ``REFERENCE_FILE_INVALID`` (``details.index`` is the position).
        """
        resolved: list[str] = []
        stored: list[str] = []
        used = 0
        try:
            for index, reference in enumerate(references):
                if not is_data_image(reference):
                    resolved.append(reference)
                    continue
                content, mime = await asyncio.to_thread(
                    _decode_data_image, reference, index, self._file_limit
                )
                size = len(content)
                used += size
                if used > self._total_limit:
                    raise _data_url_too_large(index, used, self._total_limit)
                file_id = uuid.uuid4().hex
                now = datetime.now(timezone.utc)
                object_key = (
                    f"{REFERENCES_DIR}/{FILE_KIND_IMAGE_REFERENCE}/{now:%Y}/{now:%m}/"
                    f"{file_id}.{_EXTENSIONS[mime]}"
                )
                await self._storage.put_object(
                    object_key=object_key, content=content, content_type=mime
                )
                del content
                stored.append(file_id)
                await self._files.register(
                    file_id=file_id,
                    filename=object_key.rsplit("/", 1)[-1],
                    content_type=mime,
                    file_bytes=size,
                    rel_path=object_key,
                    kind=FILE_KIND_IMAGE_REFERENCE,
                    request_id=request_id,
                    trace_id=trace_id,
                )
                resolved.append(file_content_url(file_id))
        except BaseException:
            await self.discard(stored)
            raise
        return resolved, stored

    async def discard(self, file_ids: Sequence[str]) -> None:
        """Remove reference files of a failed submission (best effort)."""
        for file_id in file_ids:
            try:
                await self._files.delete(file_id, self._storage)
            except Exception:  # noqa: BLE001 - retention sweeps what is left
                logger.warning("reference file cleanup failed file_id=%s", file_id)

    def reject_local_videos(self, references: Sequence[str]) -> None:
        """Local video files cannot be references in v1 (only http(s) URLs)."""
        for reference in references:
            file_id = local_file_id(reference)
            if file_id is not None:
                raise LiteHttpError(
                    _HTTP_BAD_REQUEST,
                    LOCAL_VIDEO_REFERENCE_UNSUPPORTED,
                    "a local video file cannot be a reference; give an http(s) URL",
                    details={"file_id": file_id},
                )

    async def _path(self, file_id: str) -> Path:
        stored = await self._files.get(file_id)
        path: Path | None = None
        if stored is not None:
            try:
                path = self._storage.path_for(stored.rel_path)
            except UnsafeObjectKeyError:
                path = None
        if path is not None and await asyncio.to_thread(path.is_file):
            return path
        raise LiteHttpError(
            _HTTP_NOT_FOUND, LITE_FILE_NOT_FOUND, "file not found", {"file_id": file_id}
        )


# ----- results -----


class ResultFileError(Exception):
    """A result could not be stored; the task fails with :attr:`code`."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True, slots=True)
class SavedResultFile:
    file_id: str
    url: str
    content_type: str
    bytes: int


def _normalise_content_type(value: str | None) -> str | None:
    if not value:
        return None
    return value.split(";", 1)[0].strip().lower() or None


def _result_too_large(limit: int) -> ResultFileError:
    return ResultFileError(RESULT_FILE_TOO_LARGE, f"result file is larger than {limit} bytes")


HttpClientFactory = Callable[[], httpx.AsyncClient]


def _default_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=RESULT_DOWNLOAD_TIMEOUT_SECONDS, follow_redirects=True)


class _TempFile:
    """A temporary file next to the final location, renamed on success."""

    def __init__(self, directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        fd, name = tempfile.mkstemp(prefix=".result.", dir=str(directory))
        self.path = Path(name)
        self.handle: BinaryIO = os.fdopen(fd, "wb")

    def finish(self, target: Path) -> None:
        self.handle.close()
        os.replace(self.path, target)

    def discard(self) -> None:
        self.handle.close()
        try:
            self.path.unlink()
        except OSError:
            pass


class ResultFileWriter:
    """Stores result images / videos as files of ``kind`` (``image_result`` / ``video_result``)."""

    def __init__(
        self,
        files: SqliteUploadedFileRepository,
        storage: LocalObjectStorage,
        *,
        client_factory: HttpClientFactory = _default_client,
    ) -> None:
        self._files = files
        self._storage = storage
        self._client_factory = client_factory

    async def discard(self, saved: Sequence[SavedResultFile]) -> None:
        """Remove files a result stored before a later part of it failed (best effort)."""
        for item in saved:
            try:
                await self._files.delete(item.file_id, self._storage)
            except Exception:  # noqa: BLE001 - retention sweeps what is left
                logger.warning("result file cleanup failed file_id=%s", item.file_id)

    def _object_key(self, kind: str, file_id: str, content_type: str) -> str:
        now = datetime.now(timezone.utc)
        extension = _EXTENSIONS.get(content_type, "bin")
        return f"{RESULTS_DIR}/{kind}/{now:%Y}/{now:%m}/{file_id}.{extension}"

    async def _register(
        self,
        *,
        kind: str,
        file_id: str,
        object_key: str,
        content_type: str,
        size: int,
        request_id: str | None,
        trace_id: str | None,
    ) -> SavedResultFile:
        await self._files.register(
            file_id=file_id,
            filename=object_key.rsplit("/", 1)[-1],
            content_type=content_type,
            file_bytes=size,
            rel_path=object_key,
            kind=kind,
            request_id=request_id,
            trace_id=trace_id,
        )
        return SavedResultFile(
            file_id=file_id, url=file_content_url(file_id), content_type=content_type, bytes=size
        )

    async def save_base64(
        self,
        data: str,
        *,
        kind: str,
        limit: int,
        content_type: str | None = None,
        request_id: str | None = None,
        trace_id: str | None = None,
    ) -> SavedResultFile:
        """Decode an upstream ``b64_json`` value; the size is checked before decoding."""
        if len(data) // 4 * 3 > limit + 2:
            raise _result_too_large(limit)
        try:
            content = base64.b64decode(data, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise ResultFileError(
                RESULT_FILE_DOWNLOAD_FAILED, "upstream returned malformed base64"
            ) from exc
        if len(content) > limit:
            raise _result_too_large(limit)
        mime = (
            sniff_image_type(content[:_SNIFF_BYTES])
            or sniff_video_type(content[:_SNIFF_BYTES])
            or _normalise_content_type(content_type)
            or _DEFAULT_CONTENT_TYPE
        )
        file_id = uuid.uuid4().hex
        object_key = self._object_key(kind, file_id, mime)
        await self._storage.put_object(object_key=object_key, content=content, content_type=mime)
        return await self._register(
            kind=kind,
            file_id=file_id,
            object_key=object_key,
            content_type=mime,
            size=len(content),
            request_id=request_id,
            trace_id=trace_id,
        )

    async def save_url(
        self,
        url: str,
        *,
        kind: str,
        limit: int,
        request_id: str | None = None,
        trace_id: str | None = None,
    ) -> SavedResultFile:
        """Stream an upstream result URL to disk; stops as soon as ``limit`` is passed."""
        file_id = uuid.uuid4().hex
        staging = self._storage.path_for(f"{RESULTS_DIR}/{kind}")
        temp = await asyncio.to_thread(_TempFile, staging)
        try:
            size, head, header_type = await self._download(url, temp, limit)
            mime = (
                sniff_image_type(head)
                or sniff_video_type(head)
                or header_type
                or _DEFAULT_CONTENT_TYPE
            )
            object_key = self._object_key(kind, file_id, mime)
            target = self._storage.path_for(object_key)
            await asyncio.to_thread(target.parent.mkdir, parents=True, exist_ok=True)
            await asyncio.to_thread(temp.finish, target)
        except BaseException:
            await asyncio.to_thread(temp.discard)
            raise
        return await self._register(
            kind=kind,
            file_id=file_id,
            object_key=object_key,
            content_type=mime,
            size=size,
            request_id=request_id,
            trace_id=trace_id,
        )

    async def _download(
        self, url: str, temp: _TempFile, limit: int
    ) -> tuple[int, bytes, str | None]:
        if not url.startswith(_REMOTE_PREFIXES):
            raise ResultFileError(RESULT_FILE_DOWNLOAD_FAILED, "result URL is not http(s)")
        size = 0
        head = b""
        header_type: str | None = None
        try:
            async with self._client_factory() as client:
                async with client.stream("GET", url) as response:
                    response.raise_for_status()
                    declared = response.headers.get("content-length")
                    if declared is not None and declared.isdigit() and int(declared) > limit:
                        raise _result_too_large(limit)
                    header_type = _normalise_content_type(response.headers.get("content-type"))
                    async for chunk in response.aiter_bytes(MEDIA_CHUNK_BYTES):
                        size += len(chunk)
                        if size > limit:
                            raise _result_too_large(limit)
                        if len(head) < _SNIFF_BYTES:
                            head = (head + chunk)[:_SNIFF_BYTES]
                        await asyncio.to_thread(temp.handle.write, chunk)
        except httpx.HTTPError as exc:
            raise ResultFileError(
                RESULT_FILE_DOWNLOAD_FAILED,
                f"result download failed ({exc.__class__.__name__})",
            ) from exc
        return size, head, header_type


__all__ = [
    "RESULTS_DIR",
    "ReferenceInliner",
    "ResultFileError",
    "ResultFileWriter",
    "SavedResultFile",
    "local_file_id",
    "sniff_image_type",
    "sniff_video_type",
]
