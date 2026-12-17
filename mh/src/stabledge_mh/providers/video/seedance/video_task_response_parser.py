"""Seedance video task response parser."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.video_generation_result import (
    VideoArtifact,
    VideoFrameArtifact,
    VideoGenerationResult,
    VideoUsage,
)

_PROVIDER = "seedance"


def parse_create_task_id(body: Mapping[str, Any]) -> str:
    """Extract Seedance provider task id from a create-task response."""
    raw_id = body.get("id") or body.get("task_id")
    if not isinstance(raw_id, str) or not raw_id.strip():
        raise NonRetryableProviderException(
            message="Seedance create-task response missing id",
            code=ErrorCodeEnum.PROVIDER_RESPONSE_INCOMPLETE,
        )
    return raw_id.strip()


def parse_task_result(
    *,
    body: Mapping[str, Any],
    provider_model: str,
    provider_task_id: str,
) -> VideoGenerationResult:
    """Translate a Seedance task query response into a domain result."""
    status = _parse_status(body.get("status"))
    error_code, error_message = _parse_error(body.get("error"))
    content = body.get("content")
    content_map = content if isinstance(content, Mapping) else {}
    usage_map = _usage_mapping(body.get("usage"))

    return VideoGenerationResult(
        provider=_PROVIDER,
        model=provider_model,
        provider_task_id=provider_task_id,
        status=status,
        video=_parse_video(content_map, body) if status is VideoTaskStatusEnum.SUCCEEDED else None,
        last_frame=_parse_last_frame(content_map) if status is VideoTaskStatusEnum.SUCCEEDED else None,
        usage=_parse_usage(usage_map) if usage_map is not None else None,
        raw_response=dict(body),
        error_code=error_code,
        error_message=error_message,
    )


def _parse_status(raw: Any) -> VideoTaskStatusEnum:
    value = str(raw or "").lower()
    if value in {"queued", "pending"}:
        return VideoTaskStatusEnum.QUEUED
    if value in {"submitted"}:
        return VideoTaskStatusEnum.SUBMITTED
    if value in {"running", "processing", "in_progress"}:
        return VideoTaskStatusEnum.RUNNING
    if value in {"succeeded", "success", "completed", "done"}:
        return VideoTaskStatusEnum.SUCCEEDED
    if value in {"failed", "error"}:
        return VideoTaskStatusEnum.FAILED
    if value in {"canceled", "cancelled"}:
        return VideoTaskStatusEnum.CANCELED
    if value in {"expired"}:
        return VideoTaskStatusEnum.EXPIRED
    return VideoTaskStatusEnum.RUNNING


def _usage_mapping(raw: Any) -> Mapping[str, Any] | None:
    return raw if isinstance(raw, Mapping) else None


def _parse_usage(raw: Mapping[str, Any]) -> VideoUsage:
    completion_raw = raw.get("completion_tokens") or raw.get("total_tokens")
    completion_tokens = (
        int(completion_raw)
        if isinstance(completion_raw, (int, float)) and not isinstance(completion_raw, bool)
        else 0
    )
    return VideoUsage(completion_tokens=completion_tokens, raw_usage=dict(raw))


def _parse_video(content: Mapping[str, Any], body: Mapping[str, Any]) -> VideoArtifact | None:
    raw_url = content.get("video_url") or content.get("url")
    if not isinstance(raw_url, str) or not raw_url:
        return None
    raw_duration = content.get("duration")
    if raw_duration is None:
        raw_duration = body.get("duration")
    duration = (
        int(raw_duration)
        if isinstance(raw_duration, (int, float)) and not isinstance(raw_duration, bool)
        else None
    )
    raw_resolution = content.get("resolution")
    if raw_resolution is None:
        raw_resolution = body.get("resolution")
    return VideoArtifact(
        url=raw_url,
        resolution=str(raw_resolution) if raw_resolution else None,
        duration=duration,
    )


def _parse_last_frame(content: Mapping[str, Any]) -> VideoFrameArtifact | None:
    raw_url = content.get("last_frame_url")
    if not isinstance(raw_url, str) or not raw_url:
        return None
    return VideoFrameArtifact(url=raw_url)


def _parse_error(raw: Any) -> tuple[str | None, str | None]:
    if isinstance(raw, Mapping):
        code = raw.get("code")
        message = raw.get("message")
        return (
            str(code) if code is not None else None,
            str(message) if message is not None else None,
        )
    return (None, None)


__all__ = ["parse_create_task_id", "parse_task_result"]
