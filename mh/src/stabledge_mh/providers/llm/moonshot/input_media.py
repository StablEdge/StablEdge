"""Anthropic image blocks → Moonshot Chat Completions vision parts.

Kimi vision accepts base64 data URLs inside ``image_url`` parts. Public HTTP
image URLs are intentionally rejected because Moonshot's documented vision
contract only supports base64 or previously uploaded ``ms://`` resources.
The unified Messages API currently exposes base64 image sources, so this
module implements that path without adding a file-upload side channel.
"""

from __future__ import annotations

import base64
import binascii
from typing import Any

from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException

_SUPPORTED_IMAGE_MEDIA_TYPES = frozenset(
    {"image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"}
)
# Moonshot limits the complete request body to 100 MB. Keeping an individual
# base64 field below the same ceiling guarantees an obviously oversized image
# fails locally; JSON overhead is handled by the upstream's aggregate limit.
_MAX_BASE64_CHARACTERS = 100_000_000


def image_block_to_chat_part(block: dict[str, Any]) -> dict[str, Any]:
    """Convert one Anthropic base64 image block to a Kimi ``image_url`` part."""

    source = block.get("source")
    if not isinstance(source, dict):
        _raise_validation("moonshot image block requires a source object")

    source_type = str(source.get("type") or "")
    if source_type != "base64":
        _raise_validation(
            "moonshot vision only supports base64 image sources on the unified "
            f"interface (got source.type={source_type!r})"
        )

    media_type = str(source.get("media_type") or "").lower()
    if media_type not in _SUPPORTED_IMAGE_MEDIA_TYPES:
        raise NonRetryableProviderException(
            message=(
                "moonshot vision unsupported image media type: "
                f"{media_type!r}; expected png/jpeg/webp/gif"
            ),
            code=ErrorCodeEnum.UNSUPPORTED_MEDIA_TYPE,
            status_code=422,
        )

    data = source.get("data")
    if not isinstance(data, str) or not data:
        _raise_validation("moonshot base64 image source requires non-empty data")
    if len(data) > _MAX_BASE64_CHARACTERS:
        _raise_validation("moonshot base64 image exceeds the 100 MB request-body ceiling")
    try:
        base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        _raise_validation("moonshot image source contains invalid base64 data")

    canonical_media_type = "image/jpeg" if media_type == "image/jpg" else media_type
    return {
        "type": "image_url",
        "image_url": {
            "url": f"data:{canonical_media_type};base64,{data}",
        },
    }


def _raise_validation(message: str) -> None:
    raise NonRetryableProviderException(
        message=message,
        code=ErrorCodeEnum.VALIDATION_ERROR,
        status_code=422,
    )


__all__ = ["image_block_to_chat_part"]
