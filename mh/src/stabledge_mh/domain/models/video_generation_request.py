"""Internal domain payload for video generation tasks."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

VideoContentType = Literal["text", "image_url", "video_url", "audio_url"]


@dataclass(slots=True)
class VideoContentPart:
    """One typed content block in the platform-neutral video request."""

    type: VideoContentType
    text: str | None = None
    url: str | None = None
    role: str | None = None


@dataclass(slots=True)
class VideoGenerationRequest:
    """Internal request consumed by video provider adapters."""

    trace_id: str
    request_id: str
    model_id: str
    content: list[VideoContentPart]
    ratio: str = "adaptive"
    duration: int = 5
    resolution: str = "720p"
    generate_audio: bool = True
    watermark: bool = False
    return_last_frame: bool = False
    priority: int | None = None
    safety_identifier: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)
    user: str | None = None


__all__ = ["VideoContentPart", "VideoContentType", "VideoGenerationRequest"]
