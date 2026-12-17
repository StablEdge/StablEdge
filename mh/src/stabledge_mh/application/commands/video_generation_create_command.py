"""Application-layer command for ``POST /v1/video/generations``."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.models.caller_identity import BillingIdentity


@dataclass(slots=True)
class VideoGenerationCreateCommand:
    """Command object consumed by the video generation application service."""

    trace_id: str
    request_id: str
    model_id: str
    content: list[dict[str, Any]]
    billing_identity: BillingIdentity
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
    idempotency_key: str | None = None


__all__ = ["VideoGenerationCreateCommand"]
