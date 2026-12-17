"""Video generation request schemas."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from stabledge_mh.config.constants import (
    DEFAULT_MULTIMEDIA_AUTH_KIND,
    DEFAULT_MULTIMEDIA_PRIORITY,
    DEFAULT_MULTIMEDIA_STATUS,
    DEFAULT_MULTIMEDIA_WEIGHT,
    ENDPOINT_VIDEO_GENERATION,
)

_MAX_IMAGE_INPUTS = 9
_MAX_VIDEO_INPUTS = 3
_MAX_AUDIO_INPUTS = 3
_VIDEO_DOMAIN = "video"


class VideoContentPartRequest(BaseModel):
    """One typed content block for ``POST /v1/video/generations``."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["text", "image_url", "video_url", "audio_url"]
    text: str | None = None
    url: str | None = None
    role: str | None = None
    image_url: dict[str, str] | None = None
    video_url: dict[str, str] | None = None
    audio_url: dict[str, str] | None = None

    @model_validator(mode="after")
    def _validate_content(self) -> "VideoContentPartRequest":
        if self.type == "text":
            if not (self.text or "").strip():
                raise ValueError("text content part requires non-empty text")
            return self
        url = self.to_command_part().get("url")
        if not isinstance(url, str) or not url.strip():
            raise ValueError(f"{self.type} content part requires a non-empty url")
        return self

    def to_command_part(self) -> dict[str, Any]:
        """Project request block into the platform-neutral command shape."""
        nested = {
            "image_url": self.image_url,
            "video_url": self.video_url,
            "audio_url": self.audio_url,
        }.get(self.type)
        url = self.url
        if url is None and isinstance(nested, dict):
            url = nested.get("url")
        payload: dict[str, Any] = {"type": self.type}
        if self.text is not None:
            payload["text"] = self.text
        if url is not None:
            payload["url"] = url
        if self.role is not None:
            payload["role"] = self.role
        return payload


class VideoGenerationRequest(BaseModel):
    """Unified video generation request body."""

    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1, description="model_id slug resolved by the video registry")
    content: list[VideoContentPartRequest] = Field(min_length=1)
    ratio: str = "adaptive"
    duration: int = Field(default=5, ge=1)
    resolution: str = "720p"
    generate_audio: bool = True
    watermark: bool = False
    return_last_frame: bool = False
    priority: int | None = None
    safety_identifier: str | None = None
    extra: dict[str, Any] = Field(default_factory=dict)
    user: str | None = None

    @field_validator("content")
    @classmethod
    def _require_text_or_visual(cls, value: list[VideoContentPartRequest]):
        image_count = sum(1 for part in value if part.type == "image_url")
        video_count = sum(1 for part in value if part.type == "video_url")
        audio_count = sum(1 for part in value if part.type == "audio_url")
        if image_count > _MAX_IMAGE_INPUTS:
            raise ValueError(f"video generation supports at most {_MAX_IMAGE_INPUTS} images")
        if video_count > _MAX_VIDEO_INPUTS:
            raise ValueError(f"video generation supports at most {_MAX_VIDEO_INPUTS} videos")
        if audio_count > _MAX_AUDIO_INPUTS:
            raise ValueError(f"video generation supports at most {_MAX_AUDIO_INPUTS} audios")
        if audio_count and not (image_count or video_count):
            raise ValueError("video generation audio input requires at least one image or video")
        if not any(part.type in {"text", "image_url", "video_url"} for part in value):
            raise ValueError("video generation content requires text, image, or video input")
        return value


class VideoModelEndpointUpsertRequest(BaseModel):
    """Request body for video provider endpoint/key configuration."""

    model_config = ConfigDict(extra="forbid", protected_namespaces=())

    uuid: str | None = Field(default=None, description="Existing row UUID to update")
    domain: str = Field(default=_VIDEO_DOMAIN, max_length=20)
    model_id: str = Field(min_length=1, max_length=100)
    provider: str = Field(min_length=1, max_length=50)
    provider_model_name: str = Field(min_length=1, max_length=200)
    endpoint_kind: str = Field(default=ENDPOINT_VIDEO_GENERATION, max_length=64)
    base_url: str | None = Field(default=None, max_length=500)
    api_key_ciphertext: str | None = Field(default=None)
    auth_kind: str = Field(default=DEFAULT_MULTIMEDIA_AUTH_KIND, max_length=50)
    priority: int = Field(default=DEFAULT_MULTIMEDIA_PRIORITY, ge=0)
    weight: int = Field(default=DEFAULT_MULTIMEDIA_WEIGHT, ge=1)
    max_concurrency: int | None = Field(default=None, ge=1)
    rpm_limit: int | None = Field(default=None, ge=1)
    status: str = Field(default=DEFAULT_MULTIMEDIA_STATUS, max_length=20)
    extra_config: dict[str, Any] = Field(default_factory=dict)


__all__ = [
    "VideoContentPartRequest",
    "VideoGenerationRequest",
    "VideoModelEndpointUpsertRequest",
]
