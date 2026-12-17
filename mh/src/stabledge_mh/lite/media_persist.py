"""Result persistence of the Me core (alignment draft §11.4 six).

Drop-in replacements for the server's OSS persist services: the image and
video application services call ``persist`` exactly as on the server, and
the core stores the upstream bytes under ``files/results/`` through
:class:`~app.lite.media_files.ResultFileWriter` instead of uploading to OSS.

* images: every item (URL or ``b64_json``) becomes ``/v1/files/{id}/content``;
  the thumbnail URL is the image itself (the server does the same when
  thumbnails are disabled), ``b64_json`` is dropped by ``apply_oss_urls``;
* videos: the video URL (or inline base64 in the raw response) and the last
  frame are stored; persisted URLs are local and never expire, so
  :meth:`LiteVideoPersistService.refresh_result_snapshot_urls` is identity.

A failed store raises :class:`AppBaseException` with the result error code
(``RESULT_FILE_TOO_LARGE`` / ``RESULT_FILE_DOWNLOAD_FAILED``), which the
image worker writes onto the task as is.
"""

from __future__ import annotations

import time
import uuid
from typing import Any

from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.base_exception import AppBaseException
from stabledge_mh.domain.models.image_generation_record import ImageGenerationRecord
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.domain.models.image_generation_result import ImageGenerationResult, ImageItem
from stabledge_mh.domain.models.video_generation_result import VideoGenerationResult
from stabledge_mh.lite.constants import (
    FILE_KIND_IMAGE_RESULT,
    FILE_KIND_VIDEO_RESULT,
    RESULT_IMAGE_MAX_BYTES,
    RESULT_VIDEO_MAX_BYTES,
)
from stabledge_mh.lite.media_files import ResultFileError, ResultFileWriter, SavedResultFile
from stabledge_mh.services.image_oss_persist_payload import usage_to_json
from stabledge_mh.services.image_oss_persist_service import PersistResult
from stabledge_mh.services.video_oss_persist_service import VideoOssPersistResult

_HTTP_BAD_GATEWAY = 502


def _as_app_error(exc: ResultFileError) -> AppBaseException:
    return AppBaseException(code=exc.code, message=exc.message, status_code=_HTTP_BAD_GATEWAY)


class LiteImagePersistService:
    def __init__(self, writer: ResultFileWriter, *, limit: int = RESULT_IMAGE_MAX_BYTES) -> None:
        self._writer = writer
        self._limit = limit

    async def persist(
        self,
        *,
        request: ImageGenerationRequest,
        result: ImageGenerationResult,
        provider: ProviderEnum,
        provider_model: str,
    ) -> PersistResult:
        urls: list[str] = []
        stored: list[SavedResultFile] = []
        from_b64 = False
        try:
            for item in result.images:
                saved = await self._save(item, request)
                if saved is None:
                    continue
                stored.append(saved)
                urls.append(saved.url)
                from_b64 = from_b64 or bool(item.b64_json)
        except ResultFileError as exc:
            # The job fails: images stored before the failing one are removed.
            await self._writer.discard(stored)
            raise _as_app_error(exc) from exc
        except Exception:
            # Cancellation is left to the retention sweep (no awaits while cancelling).
            await self._writer.discard(stored)
            raise
        record = ImageGenerationRecord(
            record_id=uuid.uuid4().hex,
            trace_id=request.trace_id,
            request_id=request.request_id,
            model_id=request.model_id,
            provider=provider,
            provider_model=provider_model,
            oss_urls=list(urls),
            thumbnail_oss_urls=list(urls),
            b64_json_persisted=from_b64,
            usage_json=usage_to_json(result.usage),
            created_at=int(time.time()),
        )
        return PersistResult(
            record=record,
            image_oss_urls=urls,
            thumbnail_oss_urls=list(urls),
            b64_json_persisted=from_b64,
        )

    async def _save(
        self, item: ImageItem, request: ImageGenerationRequest
    ) -> SavedResultFile | None:
        if item.b64_json:
            return await self._writer.save_base64(
                item.b64_json,
                kind=FILE_KIND_IMAGE_RESULT,
                limit=self._limit,
                request_id=request.request_id,
                trace_id=request.trace_id,
            )
        if item.url:
            return await self._writer.save_url(
                item.url,
                kind=FILE_KIND_IMAGE_RESULT,
                limit=self._limit,
                request_id=request.request_id,
                trace_id=request.trace_id,
            )
        return None


def _inline_video_base64(raw_response: dict[str, Any] | None) -> str | None:
    """First ``videos[].bytesBase64Encoded`` of a raw response (same lookup as the server)."""
    if not isinstance(raw_response, dict):
        return None
    response = raw_response.get("response")
    if not isinstance(response, dict):
        return None
    videos = response.get("videos")
    if not isinstance(videos, list):
        return None
    for video in videos:
        if isinstance(video, dict):
            data = video.get("bytesBase64Encoded")
            if isinstance(data, str) and data:
                return data
    return None


class LiteVideoPersistService:
    def __init__(
        self,
        writer: ResultFileWriter,
        *,
        video_limit: int = RESULT_VIDEO_MAX_BYTES,
        frame_limit: int = RESULT_IMAGE_MAX_BYTES,
    ) -> None:
        self._writer = writer
        self._video_limit = video_limit
        self._frame_limit = frame_limit

    async def persist(
        self, *, result: VideoGenerationResult, trace_id: str, request_id: str
    ) -> VideoOssPersistResult:
        if result.video is None:
            return VideoOssPersistResult()
        try:
            video = await self._save_video(result, trace_id=trace_id, request_id=request_id)
            if video is None:
                return VideoOssPersistResult()
            frame: SavedResultFile | None = None
            if result.last_frame is not None and result.last_frame.url:
                frame = await self._writer.save_url(
                    result.last_frame.url,
                    kind=FILE_KIND_VIDEO_RESULT,
                    limit=self._frame_limit,
                    request_id=request_id,
                    trace_id=trace_id,
                )
        except ResultFileError as exc:
            raise _as_app_error(exc) from exc
        if result.video.mime_type is None:
            result.video.mime_type = video.content_type
        return VideoOssPersistResult(
            video_url=video.url, last_frame_url=frame.url if frame is not None else None
        )

    async def _save_video(
        self, result: VideoGenerationResult, *, trace_id: str, request_id: str
    ) -> SavedResultFile | None:
        assert result.video is not None
        if result.video.url:
            return await self._writer.save_url(
                result.video.url,
                kind=FILE_KIND_VIDEO_RESULT,
                limit=self._video_limit,
                request_id=request_id,
                trace_id=trace_id,
            )
        inline = _inline_video_base64(result.raw_response)
        if inline is None:
            return None
        return await self._writer.save_base64(
            inline,
            kind=FILE_KIND_VIDEO_RESULT,
            limit=self._video_limit,
            content_type=result.video.mime_type,
            request_id=request_id,
            trace_id=trace_id,
        )

    async def refresh_result_snapshot_urls(self, snapshot: dict[str, Any]) -> dict[str, Any]:
        return snapshot


__all__ = ["LiteImagePersistService", "LiteVideoPersistService"]
