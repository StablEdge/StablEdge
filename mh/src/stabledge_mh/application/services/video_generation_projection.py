"""Helpers for projecting video domain objects into persisted snapshots."""

from __future__ import annotations

from stabledge_mh.domain.models.video_generation_result import VideoGenerationResult


def result_to_snapshot(result: VideoGenerationResult) -> dict:
    """Return the stable subset persisted on a local video task row."""
    return {
        "provider": result.provider,
        "model": result.model,
        "provider_task_id": result.provider_task_id,
        "status": result.status.value,
        "video": (
            {
                "url": result.video.url,
                "oss_url": result.video.oss_url,
                "oss_bucket": result.video.oss_bucket,
                "oss_object_key": result.video.oss_object_key,
                "oss_etag": result.video.oss_etag,
                "oss_request_id": result.video.oss_request_id,
                "resolution": result.video.resolution,
                "duration": result.video.duration,
                "mime_type": result.video.mime_type,
            }
            if result.video is not None
            else None
        ),
        "last_frame": (
            {
                "url": result.last_frame.url,
                "oss_url": result.last_frame.oss_url,
                "oss_bucket": result.last_frame.oss_bucket,
                "oss_object_key": result.last_frame.oss_object_key,
                "oss_etag": result.last_frame.oss_etag,
                "oss_request_id": result.last_frame.oss_request_id,
            }
            if result.last_frame is not None
            else None
        ),
    }


def result_raw_usage(result: VideoGenerationResult) -> dict | None:
    """Return raw usage dict suitable for DB persistence."""
    if result.usage is None:
        return None
    if result.usage.raw_usage is not None:
        return dict(result.usage.raw_usage)
    return {
        "completion_tokens": result.usage.completion_tokens,
        "input_tokens": result.usage.input_tokens,
        "output_tokens": result.usage.output_tokens,
        "total_tokens": result.usage.total_tokens,
    }


__all__ = ["result_raw_usage", "result_to_snapshot"]
