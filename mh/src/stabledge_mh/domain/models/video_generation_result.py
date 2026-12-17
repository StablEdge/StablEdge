"""Provider-normalized video generation task results."""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from stabledge_mh.domain.enums.video_task_status_enum import VideoTaskStatusEnum


@dataclass(slots=True)
class VideoArtifact:
    """One generated video artifact."""

    url: str | None = None
    oss_url: str | None = None
    oss_bucket: str | None = None
    oss_object_key: str | None = None
    oss_etag: str | None = None
    oss_request_id: str | None = None
    resolution: str | None = None
    duration: int | None = None
    mime_type: str | None = None


@dataclass(slots=True)
class VideoFrameArtifact:
    """Optional frame artifact returned by a video provider."""

    url: str | None = None
    oss_url: str | None = None
    oss_bucket: str | None = None
    oss_object_key: str | None = None
    oss_etag: str | None = None
    oss_request_id: str | None = None


@dataclass(slots=True)
class VideoUsage:
    """Video-domain usage metric for billing and audit."""

    completion_tokens: int = 0
    raw_usage: dict[str, Any] | None = None
    input_tokens: int = 0
    output_tokens: int | None = None
    total_tokens: int | None = None

    def __post_init__(self) -> None:
        if self.output_tokens is None:
            self.output_tokens = self.completion_tokens
        if self.total_tokens is None:
            self.total_tokens = self.input_tokens + self.output_tokens


@dataclass(slots=True)
class VideoPricingSide:
    """One side of a video billing snapshot."""

    amount: Decimal | None = None
    currency: str | None = None
    pricing_id: int | None = None


@dataclass(slots=True)
class VideoPricing:
    """Provider-cost and optional user-facing video pricing summary."""

    ledger_amount: VideoPricingSide | None = None
    user_ledger: VideoPricingSide | None = None


@dataclass(slots=True)
class VideoGenerationResult:
    """Provider-normalized result of a video task query."""

    provider: str
    model: str
    provider_task_id: str
    status: VideoTaskStatusEnum
    video: VideoArtifact | None = None
    last_frame: VideoFrameArtifact | None = None
    usage: VideoUsage | None = None
    pricing: VideoPricing | None = None
    raw_response: dict[str, Any] | None = None
    error_code: str | None = None
    error_message: str | None = None


__all__ = [
    "VideoArtifact",
    "VideoFrameArtifact",
    "VideoGenerationResult",
    "VideoPricing",
    "VideoPricingSide",
    "VideoUsage",
]
