"""Veo 3 (Vertex AI) task response parser.

Parses the LRO (Long-Running Operation) polling response into a
domain ``VideoGenerationResult``.

关键路径：
  done=false                               → RUNNING
  done=true + response.videos[].gcsUri     → SUCCEEDED
  done=true + error                        → FAILED
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.video_generation_result import (
    VideoArtifact,
    VideoGenerationResult,
    VideoUsage,
)

_PROVIDER = "veo3"


def parse_operation_result(
    *,
    body: Mapping[str, Any],
    provider_model: str,
    provider_task_id: str,
) -> VideoGenerationResult:
    """解析 LRO done=true + response → SUCCEEDED。

    Vertex AI 成功响应：
    {
      "done": true,
      "response": {
        "@type": "type.googleapis.com/cloud.ai.large_models.vision.GenerateVideoResponse",
        "videos": [
          {"gcsUri": "gs://bucket/TIMESTAMPED_FOLDER/sample_0.mp4", "mimeType": "video/mp4"}
        ]
      }
    }
    """
    response = body.get("response")
    response_map = response if isinstance(response, Mapping) else {}

    videos_raw = response_map.get("videos")
    videos = (
        [v for v in videos_raw if isinstance(v, Mapping)]
        if isinstance(videos_raw, list)
        else []
    )

    video = _parse_video(videos[0]) if videos else None

    usage = None
    rai_count = response_map.get("raiMediaFilteredCount")
    if rai_count is not None:
        usage = VideoUsage(
            raw_usage={
                "rai_media_filtered_count": int(rai_count),
                "videos_count": len(videos),
            }
        )

    return VideoGenerationResult(
        provider=_PROVIDER,
        model=provider_model,
        provider_task_id=provider_task_id,
        status=VideoTaskStatusEnum.SUCCEEDED,
        video=video,
        usage=usage,
        raw_response=dict(body),
    )


def parse_operation_error(
    *,
    body: Mapping[str, Any],
    provider_model: str,
    provider_task_id: str,
) -> VideoGenerationResult:
    """解析 LRO done=true + error → FAILED。"""
    error = body.get("error")
    error_map = error if isinstance(error, Mapping) else {}
    code = str(error_map.get("code", ""))
    message = str(error_map.get("message", ""))

    return VideoGenerationResult(
        provider=_PROVIDER,
        model=provider_model,
        provider_task_id=provider_task_id,
        status=VideoTaskStatusEnum.FAILED,
        raw_response=dict(body),
        error_code=code,
        error_message=message,
    )


def parse_create_task_id(body: Mapping[str, Any]) -> str:
    """从 create_task 响应中提取 operation name 作为 provider_task_id。

    Vertex AI 创建响应：
    {"name": "projects/123/locations/us-central1/operations/abc123"}
    """
    raw_name = body.get("name")
    if not isinstance(raw_name, str) or not raw_name.strip():
        raise NonRetryableProviderException(
            message="Veo 3 predictLongRunning response missing operation name",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )
    return raw_name.strip()


def _parse_video(video_entry: Mapping[str, Any]) -> VideoArtifact | None:
    """从 videos[0] 提取视频信息。

    支持两种返回格式：
      - gcsUri:  GCS 路径，由 gcs_media_manager 转存并最终 OSS 持久化
      - bytesBase64Encoded: base64 编码的视频数据（无 GCS 时）
    """
    gcs_uri = video_entry.get("gcsUri")
    if isinstance(gcs_uri, str) and gcs_uri:
        return VideoArtifact(
            url=gcs_uri,
            mime_type=video_entry.get("mimeType"),
        )

    b64_data = video_entry.get("bytesBase64Encoded")
    if isinstance(b64_data, str) and b64_data:
        return VideoArtifact(
            url=None,
            mime_type=video_entry.get("mimeType") or "video/mp4",
        )

    return None


__all__ = [
    "parse_operation_result",
    "parse_operation_error",
    "parse_create_task_id",
]
