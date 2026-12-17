"""OSS persistence service for video-generation results."""

from __future__ import annotations

import inspect
import time
import uuid
from dataclasses import dataclass
from typing import Any

import httpx

from stabledge_mh.config.constants import VIDEO_GENERATION_LOGGER
from stabledge_mh.domain.models.object_storage import StoredObject
from stabledge_mh.domain.models.video_generation_result import (
    VideoArtifact,
    VideoFrameArtifact,
    VideoGenerationResult,
)
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.infra.storage.failover_object_storage import maybe_pin_scope
from stabledge_mh.infra.storage.object_storage import ObjectStorage

logger = get_logger(VIDEO_GENERATION_LOGGER)

_DEFAULT_VIDEO_CONTENT_TYPE = "video/mp4"
_DEFAULT_FRAME_CONTENT_TYPE = "image/jpeg"


def _extract_inline_video(raw_response: dict[str, Any]) -> bytes | None:
    """从 provider raw_response 中提取内联 base64 视频数据。

    支持 Veo3 的 bytesBase64Encoded 格式：
      {"response": {"videos": [{"bytesBase64Encoded": "AAAA..."}]}}
    """
    import base64

    response = raw_response.get("response")
    if not isinstance(response, dict):
        return None
    videos = response.get("videos")
    if not isinstance(videos, list) or not videos:
        return None
    for v in videos:
        if not isinstance(v, dict):
            continue
        b64 = v.get("bytesBase64Encoded")
        if isinstance(b64, str) and b64:
            try:
                return base64.b64decode(b64)
            except Exception:
                continue
    return None


@dataclass(slots=True)
class VideoOssPersistResult:
    """Result of persisting a video task's provider artifacts."""

    video_url: str | None = None
    last_frame_url: str | None = None
    video_object: StoredObject | None = None
    last_frame_object: StoredObject | None = None


class VideoOssPersistService:
    """Upload provider video artifacts to platform OSS."""

    def __init__(
        self,
        *,
        object_storage: ObjectStorage,
        object_prefix: str = "video-generations",
        timeout_seconds: int = 60,
        signed_url_expires_seconds: int | None = None,
        http_transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._object_storage = object_storage
        self._object_prefix = object_prefix.strip().strip("/") or "video-generations"
        self._timeout_seconds = max(1, int(timeout_seconds))
        self._signed_url_expires_seconds = (
            max(1, int(signed_url_expires_seconds))
            if signed_url_expires_seconds is not None
            else None
        )
        self._http_transport = http_transport

    async def persist(
        self,
        *,
        result: VideoGenerationResult,
        trace_id: str,
        request_id: str,
    ) -> VideoOssPersistResult:
        """Fetch provider URLs and upload them to hub-owned OSS."""

        if result.video is None:
            return VideoOssPersistResult()

        record_id = uuid.uuid4().hex
        async with maybe_pin_scope(self._object_storage):
            # 有 URL：HTTP 下载 → 上传 OSS
            if result.video.url:
                video_object = await self._fetch_and_put(
                    url=result.video.url,
                    object_key=(
                        f"{self._object_prefix}/{trace_id}/{record_id}/video.mp4"
                    ),
                    fallback_content_type=result.video.mime_type or _DEFAULT_VIDEO_CONTENT_TYPE,
                    trace_id=trace_id,
                    request_id=request_id,
                )
            # 无 URL 但有 mime_type：检查 raw_response 中的 base64 内联数据
            elif result.raw_response and result.video.mime_type:
                video_data = _extract_inline_video(result.raw_response)
                if video_data:
                    video_object = await self._put_raw(
                        data=video_data,
                        object_key=(
                            f"{self._object_prefix}/{trace_id}/{record_id}/video.mp4"
                        ),
                        content_type=result.video.mime_type or _DEFAULT_VIDEO_CONTENT_TYPE,
                    )
                else:
                    return VideoOssPersistResult()
            else:
                return VideoOssPersistResult()
            last_frame_object: StoredObject | None = None
            if result.last_frame is not None and result.last_frame.url:
                last_frame_object = await self._fetch_and_put(
                    url=result.last_frame.url,
                    object_key=(
                        f"{self._object_prefix}/{trace_id}/{record_id}/last_frame.jpg"
                    ),
                    fallback_content_type=_DEFAULT_FRAME_CONTENT_TYPE,
                    trace_id=trace_id,
                    request_id=request_id,
                )
            video_url = await self._result_url(video_object)
            last_frame_url = (
                await self._result_url(last_frame_object)
                if last_frame_object is not None
                else None
            )
        logger.info(
            "video_oss_persist success trace_id=%s request_id=%s video_object_key=%s last_frame=%s",
            trace_id,
            request_id,
            video_object.object_key,
            bool(last_frame_object),
        )
        return VideoOssPersistResult(
            video_url=video_url,
            last_frame_url=last_frame_url,
            video_object=video_object,
            last_frame_object=last_frame_object,
        )

    async def _fetch_and_put(
        self,
        *,
        url: str,
        object_key: str,
        fallback_content_type: str,
        trace_id: str,
        request_id: str,
    ) -> StoredObject:
        started = time.perf_counter()
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(self._timeout_seconds),
            transport=self._http_transport,
        ) as client:
            response = await client.get(url)
            response.raise_for_status()
        content_type = response.headers.get("content-type") or fallback_content_type
        stored = await self._object_storage.put_object(
            object_key=object_key,
            content=response.content,
            content_type=content_type,
        )
        logger.info(
            "video_oss_persist artifact_uploaded trace_id=%s request_id=%s object_key=%s "
            "bytes=%d elapsed_ms=%.2f",
            trace_id,
            request_id,
            object_key,
            len(response.content),
            (time.perf_counter() - started) * 1000,
        )
        return stored

    async def _put_raw(
        self,
        *,
        data: bytes,
        object_key: str,
        content_type: str,
    ) -> StoredObject:
        """Upload raw bytes to OSS (no HTTP download needed)."""
        started = time.perf_counter()
        stored = await self._object_storage.put_object(
            object_key=object_key,
            content=data,
            content_type=content_type,
        )
        logger.info(
            "video_oss_persist raw_uploaded object_key=%s bytes=%d elapsed_ms=%.2f",
            object_key,
            len(data),
            (time.perf_counter() - started) * 1000,
        )
        return stored

    async def _result_url(self, stored: StoredObject) -> str:
        if self._signed_url_expires_seconds is None:
            return stored.storage_url
        signer = getattr(self._object_storage, "presign_get_object", None)
        if signer is None:
            logger.warning(
                "video_oss_persist signed_url_requested_but_storage_has_no_signer "
                "object_key=%s",
                stored.object_key,
            )
            return stored.storage_url
        signed_url = signer(
            object_key=stored.object_key,
            expires_seconds=self._signed_url_expires_seconds,
        )
        if inspect.isawaitable(signed_url):
            signed_url = await signed_url
        return str(signed_url)

    async def refresh_result_snapshot_urls(self, snapshot: dict[str, Any]) -> dict[str, Any]:
        """Return a copy of ``snapshot`` with freshly signed OSS URLs.

        Persisted task rows keep stable object keys. Public GET responses
        should materialise short-lived URLs from those keys at read time so
        an expired signed URL can be refreshed without polling the provider
        again or mutating the database row.
        """

        refreshed = dict(snapshot)
        video = _copy_artifact(refreshed.get("video"))
        if video is not None:
            await self._refresh_artifact_url(video)
            refreshed["video"] = video
        last_frame = _copy_artifact(refreshed.get("last_frame"))
        if last_frame is not None:
            await self._refresh_artifact_url(last_frame)
            refreshed["last_frame"] = last_frame
        return refreshed

    async def _refresh_artifact_url(self, artifact: dict[str, Any]) -> None:
        object_key = artifact.get("oss_object_key")
        if not isinstance(object_key, str) or not object_key:
            return
        refreshed_url = await self._result_url(
            StoredObject(
                storage_url=str(artifact.get("oss_url") or artifact.get("url") or ""),
                bucket=str(artifact.get("oss_bucket") or ""),
                object_key=object_key,
                etag=artifact.get("oss_etag"),
                request_id=artifact.get("oss_request_id"),
            )
        )
        artifact["url"] = refreshed_url
        artifact["oss_url"] = refreshed_url


def apply_video_oss_urls(
    *,
    result: VideoGenerationResult,
    persist_result: VideoOssPersistResult,
) -> VideoGenerationResult:
    """Replace provider artifact URLs with platform OSS URLs."""

    if result.video is not None and persist_result.video_url:
        result.video.url = persist_result.video_url
        result.video.oss_url = persist_result.video_url
        if persist_result.video_object is not None:
            _apply_stored_object_metadata(
                artifact=result.video,
                stored=persist_result.video_object,
            )
    if result.last_frame is not None and persist_result.last_frame_url:
        result.last_frame.url = persist_result.last_frame_url
        result.last_frame.oss_url = persist_result.last_frame_url
        if persist_result.last_frame_object is not None:
            _apply_stored_object_metadata(
                artifact=result.last_frame,
                stored=persist_result.last_frame_object,
            )
    elif result.last_frame is None and persist_result.last_frame_url:
        result.last_frame = VideoFrameArtifact(
            url=persist_result.last_frame_url,
            oss_url=persist_result.last_frame_url,
        )
        if persist_result.last_frame_object is not None:
            _apply_stored_object_metadata(
                artifact=result.last_frame,
                stored=persist_result.last_frame_object,
            )
    return result


def _copy_artifact(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    return dict(raw)


def _apply_stored_object_metadata(
    *,
    artifact: VideoArtifact | VideoFrameArtifact,
    stored: StoredObject,
) -> None:
    artifact.oss_bucket = stored.bucket
    artifact.oss_object_key = stored.object_key
    artifact.oss_etag = stored.etag
    artifact.oss_request_id = stored.request_id


__all__ = [
    "VideoOssPersistResult",
    "VideoOssPersistService",
    "apply_video_oss_urls",
]
