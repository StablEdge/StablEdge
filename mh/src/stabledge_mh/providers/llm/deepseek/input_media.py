"""Anthropic image blocks → DeepSeek Chat Completions vision parts."""

from __future__ import annotations

import base64
import binascii
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException

_SUPPORTED_IMAGE_MEDIA_TYPES = frozenset(
    {"image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"}
)
_MAX_IMAGE_BYTES = 32 * 1024 * 1024
_MAX_URL_CHARACTERS = 8192


def image_block_to_chat_part(block: dict[str, Any]) -> dict[str, Any]:
    """Convert one Anthropic image block to a DeepSeek ``image_url`` part."""

    source = block.get("source")
    if not isinstance(source, dict):
        _raise_validation("deepseek image block requires a source object")

    source_type = str(source.get("type") or "")
    if source_type == "base64":
        return _base64_source_to_chat_part(source)
    if source_type == "url":
        return _url_source_to_chat_part(source)
    _raise_validation(
        "deepseek vision supports base64 or URL image sources "
        f"(got source.type={source_type!r})"
    )


def _base64_source_to_chat_part(source: dict[str, Any]) -> dict[str, Any]:
    media_type = str(source.get("media_type") or "").lower()
    if media_type not in _SUPPORTED_IMAGE_MEDIA_TYPES:
        raise NonRetryableProviderException(
            message=(
                "deepseek vision unsupported image media type: "
                f"{media_type!r}; expected png/jpeg/webp/gif"
            ),
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )

    data = source.get("data")
    if not isinstance(data, str) or not data:
        _raise_validation("deepseek base64 image source requires non-empty data")
    try:
        decoded = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        _raise_validation("deepseek image source contains invalid base64 data")
    if len(decoded) > _MAX_IMAGE_BYTES:
        _raise_validation("deepseek image exceeds the 32 MiB per-image limit")

    canonical_media_type = "image/jpeg" if media_type == "image/jpg" else media_type
    return {
        "type": "image_url",
        "image_url": {"url": f"data:{canonical_media_type};base64,{data}"},
    }


def _url_source_to_chat_part(source: dict[str, Any]) -> dict[str, Any]:
    url = source.get("url")
    if not isinstance(url, str) or not url:
        _raise_validation("deepseek URL image source requires a non-empty URL")
    if len(url) > _MAX_URL_CHARACTERS:
        _raise_validation("deepseek image URL exceeds the 8192-character limit")
    if not url.startswith(("http://", "https://")):
        _raise_validation("deepseek image URL must use http or https")
    return {"type": "image_url", "image_url": {"url": url}}


def _raise_validation(message: str) -> None:
    raise NonRetryableProviderException(
        message=message,
        code=ErrorCodeEnum.VALIDATION_ERROR,
        status_code=422,
    )


__all__ = ["image_block_to_chat_part"]
