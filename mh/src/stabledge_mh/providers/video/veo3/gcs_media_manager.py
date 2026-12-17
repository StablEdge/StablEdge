"""Manage GCS media for Veo 3 (upload input images, download output videos).

Veo 3 的两种模式需要 GCS 交互：
  1. 首尾帧模式：图片必须上传到 GCS，Vertex AI 从 GCS 读取
  2. 输出视频：Veo 3 输出到 GCS，需要下载到本地并转存 OSS
"""

from __future__ import annotations

import tempfile
import uuid
from pathlib import Path

from stabledge_mh.domain.models.video_generation_result import VideoArtifact


class Veo3GcsMediaManager:
    """Upload OSS images to GCS and download GCS videos to OSS.

    依赖：pip install google-cloud-storage
    认证：和 auth.py 共用 GOOGLE_APPLICATION_CREDENTIALS
    """

    def __init__(
        self,
        *,
        gcs_bucket: str,
        oss_persist: "VideoOssPersistService | None" = None,  # noqa: F821
    ) -> None:
        self._gcs_bucket = gcs_bucket
        self._oss_persist = oss_persist

    async def upload_image(self, data: bytes, mime_type: str) -> str:
        """Upload image bytes to GCS, return gcsUri.

        用于首尾帧模式（图片需要 gcsUri 而不是 base64）。
        """
        from google.cloud import storage

        ext = _ext_from_mime(mime_type)
        blob_path = f"veo3-input/{uuid.uuid4().hex}{ext}"
        storage_client = storage.Client()
        bucket = storage_client.bucket(self._gcs_bucket)
        blob = bucket.blob(blob_path)
        blob.upload_from_string(data, content_type=mime_type)
        return f"gs://{self._gcs_bucket}/{blob_path}"

    async def persist_video(
        self,
        *,
        video: VideoArtifact,
        task_id: str,
    ) -> VideoArtifact | None:
        """Download GCS video and upload to hub OSS.

        video.url 为 gs:// 格式，转存后返回 OSS URL。
        """
        if not video.url or not video.url.startswith("gs://"):
            return video
        if self._oss_persist is None:
            return video

        local_path = await self._download_from_gcs(gcs_uri=video.url)
        oss_url = await self._oss_persist.persist_video(
            local_path=local_path,
            task_id=task_id,
        )
        if oss_url is None:
            return video

        return VideoArtifact(
            url=oss_url,
            mime_type=video.mime_type,
            resolution=video.resolution,
            duration=video.duration,
        )

    async def _download_from_gcs(self, gcs_uri: str) -> Path:
        from google.cloud import storage

        parts = gcs_uri.replace("gs://", "").split("/", 1)
        bucket_name = parts[0]
        blob_path = parts[1] if len(parts) > 1 else ""

        storage_client = storage.Client()
        bucket = storage_client.bucket(bucket_name)
        blob = bucket.blob(blob_path)

        tmp = Path(tempfile.mktemp(suffix=".mp4"))
        blob.download_to_filename(str(tmp))
        return tmp


def _ext_from_mime(mime_type: str) -> str:
    mapping = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/gif": ".gif",
        "image/webp": ".webp",
    }
    return mapping.get(mime_type, ".jpg")


__all__ = ["Veo3GcsMediaManager"]
