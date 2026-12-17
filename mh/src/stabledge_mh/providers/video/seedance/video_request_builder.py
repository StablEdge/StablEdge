"""Seedance video task request builder."""

from __future__ import annotations

import re
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.video_generation_request import (
    VideoContentPart,
    VideoGenerationRequest,
)

_UNSUPPORTED_EXTRA_FIELDS: frozenset[str] = frozenset(
    {"frames", "seed", "camera_fixed", "service_tier"}
)
_STRICT_FRAME_ROLES: frozenset[str] = frozenset({"first_frame", "last_frame"})
_REFERENCE_ROLES: frozenset[str] = frozenset(
    {"reference_image", "reference_video", "reference_audio"}
)
_MARKDOWN_LINK_RE = re.compile(r"^\[(?P<label>https?://[^\]]+)]\((?P<url>https?://[^)]+)\)$")


def build_create_task_body(
    *,
    request: VideoGenerationRequest,
    provider_model: str,
) -> dict[str, Any]:
    """Translate the hub video request into Seedance create-task JSON."""
    _validate_unsupported_extra(request.extra)
    _validate_content_modes(request.content)

    body: dict[str, Any] = {
        "model": provider_model,
        "content": [_content_part_to_seedance(part) for part in request.content],
        "generate_audio": request.generate_audio,
        "ratio": request.ratio,
        "duration": request.duration,
        "watermark": request.watermark,
    }
    if request.return_last_frame:
        body["return_last_frame"] = True
    if request.priority is not None:
        body["priority"] = request.priority
    if request.safety_identifier:
        body["safety_identifier"] = request.safety_identifier
    return body


def has_reference_video(request: VideoGenerationRequest) -> bool:
    """Return whether the request contains a Seedance reference video."""
    return any(part.type == "video_url" and part.role == "reference_video" for part in request.content)


def _validate_unsupported_extra(extra: dict[str, Any]) -> None:
    found = sorted(_UNSUPPORTED_EXTRA_FIELDS.intersection(extra))
    if found:
        raise ValidationException(
            message=f"Seedance 2.0 does not support fields: {', '.join(found)}",
            code=ErrorCodeEnum.VALIDATION_UNSUPPORTED_FIELD,
        )


def _validate_content_modes(content: list[VideoContentPart]) -> None:
    if not content:
        raise ValidationException("video generation content must not be empty")
    roles = {part.role for part in content if part.role}
    if roles.intersection(_STRICT_FRAME_ROLES) and roles.intersection(_REFERENCE_ROLES):
        raise ValidationException(
            "Seedance strict first/last frame mode cannot mix with reference media mode"
        )
    has_audio = any(part.type == "audio_url" for part in content)
    has_image_or_video = any(part.type in {"image_url", "video_url"} for part in content)
    if has_audio and not has_image_or_video:
        raise ValidationException("Seedance audio references require at least one image or video")


def _content_part_to_seedance(part: VideoContentPart) -> dict[str, Any]:
    if part.type == "text":
        if not part.text:
            raise ValidationException("Seedance text content requires non-empty text")
        return {"type": "text", "text": part.text}
    if not part.url:
        raise ValidationException(f"Seedance {part.type} content requires non-empty url")
    url = _normalize_url(part.url)
    if part.type == "image_url":
        return _media_block(type_name="image_url", url=url, role=part.role)
    if part.type == "video_url":
        return _media_block(type_name="video_url", url=url, role=part.role)
    if part.type == "audio_url":
        return _media_block(type_name="audio_url", url=url, role=part.role)
    raise ValidationException(
        message=f"unsupported video content type: {part.type}",
        code=ErrorCodeEnum.UNSUPPORTED_CONTENT_BLOCK_TYPE,
    )


def _media_block(*, type_name: str, url: str, role: str | None) -> dict[str, Any]:
    block: dict[str, Any] = {
        "type": type_name,
        type_name: {"url": url},
    }
    if role:
        block["role"] = role
    return block


def _normalize_url(value: str) -> str:
    stripped = value.strip()
    match = _MARKDOWN_LINK_RE.match(stripped)
    if match is not None:
        return match.group("url")
    return stripped


__all__ = ["build_create_task_body", "has_reference_video"]
