"""Volcengine Ark → hub response translation.

Volcengine ``POST /api/v3/images/generations`` returns:

.. code-block:: json

    {
        "model": "doubao-seedream-4-5-251128",
        "created": 1730000000,
        "data": [
            {"url": "...", "size": "2048x2048"},
            {"url": "...", "size": "2048x2048"}
        ],
        "usage": {
            "generated_images": 2,
            "output_tokens": 4096,
            "total_tokens": 4096
        }
    }

The hub:

* keeps the ``data`` order as the generation order (used downstream by
  the OSS persist service);
* tolerates partial ``data[].error`` payloads by skipping the failed
  item but still propagating the rest;
* normalises ``usage`` into the unified ``ImageUsage`` shape and stores
  the original Volcengine block under ``raw_usage``.
"""

from __future__ import annotations

import time
from collections.abc import Mapping
from typing import Any

from stabledge_mh.config.constants import (
    IMAGE_RESPONSE_FORMAT_B64_JSON,
    IMAGE_RESPONSE_FORMAT_URL,
)
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.image_generation_result import (
    ImageGenerationResult,
    ImageItem,
    ImageUsage,
)
from stabledge_mh.providers.image.volcengine.image_error_mapping import (
    malformed_response_exception,
)
from stabledge_mh.providers.image.volcengine.model_profile import SEEDREAM_5_0_PRO_MODEL
from stabledge_mh.providers.image.volcengine.volcengine_constants import (
    FIELD_B64_JSON,
    FIELD_CREATED,
    FIELD_DATA,
    FIELD_DATA_ERROR,
    FIELD_DATA_SIZE,
    FIELD_URL,
    FIELD_USAGE,
    USAGE_GENERATED_IMAGES,
    USAGE_OUTPUT_TOKENS,
    USAGE_TOTAL_TOKENS,
)


def parse_response(
    *,
    body: dict[str, Any],
    provider_model: str,
    aspect_ratio: str,
    canonical_size: str,
    quality: str,
    response_format: str,
) -> ImageGenerationResult:
    """Translate a 200 Volcengine body into ``ImageGenerationResult``.

    :raises NonRetryableProviderException: when the body is missing
        ``data`` or every entry is unusable; mapped to
        ``IMAGE_OUTPUT_MALFORMED`` (HTTP 502).
    """
    data_payload = body.get(FIELD_DATA)
    if not isinstance(data_payload, list) or not data_payload:
        raise malformed_response_exception("volcengine response did not include any image entries")

    items, observed_size = _extract_image_items(
        data_payload=data_payload, response_format=response_format
    )
    if not items:
        raise malformed_response_exception(
            "volcengine response yielded zero usable image entries after parsing"
        )

    usage_block = body.get(FIELD_USAGE)
    n_images, output_tokens, total_tokens = _extract_usage_tokens(
        usage_block, default_n_images=len(items)
    )

    ledger_size = observed_size if provider_model == SEEDREAM_5_0_PRO_MODEL else canonical_size
    usage = ImageUsage(
        n_images=n_images,
        aspect_ratio=aspect_ratio,
        size=ledger_size or observed_size or "",
        quality=quality,
        input_tokens=0,
        output_tokens=output_tokens,
        total_tokens=total_tokens,
        input_tokens_details=None,
        output_tokens_details=None,
        raw_usage=dict(usage_block) if isinstance(usage_block, Mapping) else None,
        # Seedream bills per generated image; its ``output_tokens`` is an
        # opaque image-size proxy with no input split, so the typed token
        # axes are never considered reported. A per_token rule bound to a
        # Volcengine model therefore always takes the fallback branch.
        token_usage_reported=False,
    )

    raw_created = body.get(FIELD_CREATED)
    created = int(raw_created) if isinstance(raw_created, (int, float)) else int(time.time())

    return ImageGenerationResult(
        provider=ProviderEnum.VOLCENGINE.value,
        model=provider_model,
        images=items,
        usage=usage,
        created=created,
    )


def _extract_image_items(
    *,
    data_payload: list[Any],
    response_format: str,
) -> tuple[list[ImageItem], str]:
    """Build ``ImageItem`` list, dropping entries that carry an error."""
    items: list[ImageItem] = []
    observed_size: str = ""
    for entry in data_payload:
        if not isinstance(entry, Mapping):
            continue
        if entry.get(FIELD_DATA_ERROR):
            continue
        item, item_size = _build_item(entry=entry, response_format=response_format)
        if item is None:
            continue
        items.append(item)
        if item_size and not observed_size:
            observed_size = item_size
    return items, observed_size


def _build_item(
    *,
    entry: Mapping[str, Any],
    response_format: str,
) -> tuple[ImageItem | None, str]:
    """Map one Volcengine ``data[]`` entry to an ``ImageItem``."""
    url = entry.get(FIELD_URL)
    b64 = entry.get(FIELD_B64_JSON)
    raw_size = entry.get(FIELD_DATA_SIZE)
    item_size = raw_size.strip() if isinstance(raw_size, str) else ""

    if response_format == IMAGE_RESPONSE_FORMAT_B64_JSON:
        if isinstance(b64, str) and b64:
            return ImageItem(b64_json=b64), item_size
        if isinstance(url, str) and url:
            return ImageItem(url=url), item_size
        return None, item_size

    # Default behaviour matches ``response_format=url`` (and also covers
    # any provider that returned both fields). The application service
    # maps url ↔ b64_json downstream when ``IMAGE_OSS_PERSIST_ENABLED``
    # is on.
    if isinstance(url, str) and url:
        return ImageItem(url=url), item_size
    if isinstance(b64, str) and b64:
        return ImageItem(b64_json=b64), item_size
    if response_format == IMAGE_RESPONSE_FORMAT_URL:
        return None, item_size
    return None, item_size


def _extract_usage_tokens(usage_block: Any, *, default_n_images: int) -> tuple[int, int, int]:
    if not isinstance(usage_block, Mapping):
        return (default_n_images, 0, 0)

    raw_n = usage_block.get(USAGE_GENERATED_IMAGES)
    n_images = (
        int(raw_n)
        if isinstance(raw_n, (int, float)) and not isinstance(raw_n, bool)
        else default_n_images
    )

    output_raw = usage_block.get(USAGE_OUTPUT_TOKENS)
    output_tokens = (
        int(output_raw)
        if isinstance(output_raw, (int, float)) and not isinstance(output_raw, bool)
        else 0
    )

    total_raw = usage_block.get(USAGE_TOTAL_TOKENS)
    if isinstance(total_raw, (int, float)) and not isinstance(total_raw, bool):
        total_tokens = int(total_raw)
    else:
        total_tokens = output_tokens
    return (n_images, output_tokens, total_tokens)
