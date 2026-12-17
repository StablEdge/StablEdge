"""Kling video task response parser.

Parses create-task and task-query responses from the Kling Omni API.

响应格式：
  创建：{"code": 0, "message": "success", "data": {"task_id": "...", "task_status": "submitted"}}
  查询：{"code": 0, "data": {"task_status": "succeed", "task_result": {"videos": [...]}}}

状态映射：
  submitted / processing  -> RUNNING
  succeed                 -> SUCCEEDED
  failed                  -> FAILED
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

_PROVIDER = "kling"


def parse_create_task_id(body: Mapping[str, Any]) -> str:
    """Extract Kling provider task id from a create-task response.

    Kling 创建响应：
    {"code": 0, "message": "success", "data": {"task_id": "0385dc79-...", "task_status": "submitted"}}
    """
    data = body.get("data")
    data_map = data if isinstance(data, Mapping) else {}

    raw_id = data_map.get("task_id")
    if not isinstance(raw_id, str) or not raw_id.strip():
        raise NonRetryableProviderException(
            message="Kling create-task response missing task_id",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )
    return raw_id.strip()


def parse_task_result(
    *,
    body: Mapping[str, Any],
    provider_model: str,
    provider_task_id: str,
) -> VideoGenerationResult:
    """Translate a Kling task query response into a domain result.

    Kling 查询响应结构：
    {
      "code": 0,
      "data": {
        "task_id": "...",
        "task_status": "succeed",
        "task_result": {
          "videos": [{"id": "...", "url": "...", "watermark_url": "...", "duration": "5"}]
        },
        "final_unit_deduction": "100",
        "created_at": 1722769557708,
        "updated_at": 1722769557708
      }
    }
    """
    data = body.get("data")
    data_map = data if isinstance(data, Mapping) else {}

    status = _parse_status(data_map.get("task_status"))
    error_code, error_message = _parse_error(body)

    # --- 成功时解析视频 ---
    video = None
    usage = None
    if status is VideoTaskStatusEnum.SUCCEEDED:
        task_result = data_map.get("task_result")
        task_result_map = task_result if isinstance(task_result, Mapping) else {}
        videos_raw = task_result_map.get("videos")
        videos = (
            [v for v in videos_raw if isinstance(v, Mapping)]
            if isinstance(videos_raw, list)
            else []
        )
        video = _parse_video(videos[0]) if videos else None

        # usage: final_unit_deduction
        raw_deduction = data_map.get("final_unit_deduction")
        if raw_deduction is not None:
            usage = VideoUsage(
                raw_usage={
                    "final_unit_deduction": str(raw_deduction),
                    "videos_count": len(videos),
                }
            )

    return VideoGenerationResult(
        provider=_PROVIDER,
        model=provider_model,
        provider_task_id=provider_task_id,
        status=status,
        video=video,
        usage=usage,
        raw_response=dict(body),
        error_code=error_code,
        error_message=error_message,
    )


def _parse_status(raw: Any) -> VideoTaskStatusEnum:
    value = str(raw or "").lower()
    if value in {"submitted", "queued", "pending"}:
        return VideoTaskStatusEnum.SUBMITTED
    if value in {"processing", "running", "in_progress"}:
        return VideoTaskStatusEnum.RUNNING
    if value in {"succeed", "success", "completed"}:
        return VideoTaskStatusEnum.SUCCEEDED
    if value in {"failed", "error"}:
        return VideoTaskStatusEnum.FAILED
    if value in {"canceled", "cancelled"}:
        return VideoTaskStatusEnum.CANCELED
    return VideoTaskStatusEnum.RUNNING


def _parse_duration(raw: Any) -> int | None:
    """Parse duration from Kling response.

    Kling 返回 duration 为字符串（如 "5"），需要兼容 int/float 和 str 类型。
    """
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        return int(raw)
    if isinstance(raw, str) and raw.strip().isdigit():
        return int(raw.strip())
    return None


def _parse_video(video_entry: Mapping[str, Any]) -> VideoArtifact | None:
    """从 task_result.videos[0] 提取视频信息。

    字段路径：data.task_result.videos[0]
      - url: 视频直链
      - watermark_url: 带水印版本
      - duration: 字符串
    """
    raw_url = video_entry.get("url")
    if not isinstance(raw_url, str) or not raw_url:
        return None

    raw_duration = video_entry.get("duration")
    duration = _parse_duration(raw_duration)
    return VideoArtifact(
        url=raw_url,
        duration=duration,
    )


def _parse_error(body: Mapping[str, Any]) -> tuple[str | None, str | None]:
    """从响应中提取错误信息。

    Kling 错误格式：{"code": 1200, "message": "parameter error"}
    """
    code_raw = body.get("code")
    if code_raw is not None and code_raw != 0:
        message = body.get("message")
        return (
            str(code_raw),
            str(message) if message is not None else None,
        )
    return (None, None)


__all__ = ["parse_create_task_id", "parse_task_result"]
