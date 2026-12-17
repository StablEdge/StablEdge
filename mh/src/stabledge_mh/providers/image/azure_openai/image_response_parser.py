"""Azure → hub response translation.

Migrated from
``azure_openai_backend/app/gateways/azure_openai_image_gateway.py``
(`_parse_success` / `_extract_usage`).

Azure GPT-image deployments always return the image data inline as
``b64_json`` strings. The hub maps them to ``ImageItem`` instances and
forwards the ``b64_json`` payload by default; the application service
or the OSS persistence layer is responsible for any later conversion
to URL form.
"""

from __future__ import annotations

import time
from collections.abc import Mapping
from typing import Any

from stabledge_mh.config.constants import (
    IMAGE_RESPONSE_FORMAT_B64_JSON,
)
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.models.image_generation_result import (
    ImageGenerationResult,
    ImageItem,
    ImageUsage,
)
from stabledge_mh.providers.image.azure_openai.azure_openai_constants import (
    FIELD_B64_JSON,
    FIELD_CREATED,
    FIELD_DATA,
    FIELD_USAGE,
    USAGE_INPUT_TOKENS,
    USAGE_INPUT_TOKENS_DETAILS,
    USAGE_OUTPUT_TOKENS,
    USAGE_OUTPUT_TOKENS_DETAILS,
    USAGE_TOTAL_TOKENS,
)
from stabledge_mh.providers.image.azure_openai.image_error_mapping import (
    malformed_response_exception,
)
from stabledge_mh.providers.image.token_usage import (
    UNREPORTED_OPENAI_AXES,
    OpenAIImageTokenAxes,
    coerce_token_count,
    openai_image_token_axes,
)


def parse_success(
    *,
    body: dict[str, Any],
    provider_model: str,
    n_requested: int,
    aspect_ratio: str,
    canonical_size: str,
    quality: str,
    response_format: str,
) -> ImageGenerationResult:
    """Translate a 200 Azure body into ``ImageGenerationResult``.

    :raises NonRetryableProviderException: when the body is missing
        ``data`` / ``b64_json`` (mapped to ``IMAGE_OUTPUT_MALFORMED``,
        HTTP 502).
    """
    images_payload = body.get(FIELD_DATA) or []
    if not isinstance(images_payload, list) or not images_payload:
        raise malformed_response_exception(
            "azure_openai response did not include any image entries"
        )

    items: list[ImageItem] = []
    for entry in images_payload:
        if not isinstance(entry, dict):
            continue
        b64_payload = entry.get(FIELD_B64_JSON)
        if not isinstance(b64_payload, str) or not b64_payload:
            raise malformed_response_exception(
                "azure_openai response entry missing b64_json payload"
            )
        # b64_json stays on the wire; OSS persistence optionally uploads
        # it. ``response_format=url`` callers see the b64 payload but
        # the application service maps it back during OSS persist.
        if response_format == IMAGE_RESPONSE_FORMAT_B64_JSON:
            items.append(ImageItem(b64_json=b64_payload))
        else:
            items.append(ImageItem(b64_json=b64_payload))

    if not items:
        raise malformed_response_exception(
            "azure_openai response yielded zero usable image entries after parsing"
        )

    usage_block = body.get(FIELD_USAGE)
    input_tokens, output_tokens, total_tokens = _extract_usage_tokens(usage_block)
    input_tokens_details = _extract_usage_details(usage_block, USAGE_INPUT_TOKENS_DETAILS)
    output_tokens_details = _extract_usage_details(usage_block, USAGE_OUTPUT_TOKENS_DETAILS)
    axes = _extract_token_axes(usage_block, input_tokens_details, output_tokens_details)
    usage = ImageUsage(
        n_images=len(items),
        aspect_ratio=aspect_ratio,
        size=canonical_size,
        quality=quality,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        total_tokens=total_tokens,
        input_tokens_details=input_tokens_details,
        output_tokens_details=output_tokens_details,
        raw_usage=dict(usage_block) if isinstance(usage_block, Mapping) else None,
        text_input_tokens=axes.text_input_tokens,
        image_input_tokens=axes.image_input_tokens,
        cached_input_tokens=axes.cached_input_tokens,
        image_output_tokens=axes.image_output_tokens,
        thoughts_tokens=axes.thoughts_tokens,
        token_usage_reported=axes.token_usage_reported,
        text_output_tokens=axes.text_output_tokens,
        output_detail_image_tokens=axes.output_detail_image_tokens,
        output_detail_text_tokens=axes.output_detail_text_tokens,
    )

    raw_created = body.get(FIELD_CREATED)
    created = int(raw_created) if isinstance(raw_created, (int, float)) else int(time.time())

    # n_requested kept for diagnostics; the hub does not enforce that
    # Azure honoured the n value (Azure may legitimately return fewer
    # images on partial moderation).
    _ = n_requested

    return ImageGenerationResult(
        provider=ProviderEnum.AZURE_OPENAI.value,
        model=provider_model,
        images=items,
        usage=usage,
        created=created,
    )


def _extract_usage_tokens(usage_block: Any) -> tuple[int, int, int]:
    if not isinstance(usage_block, dict):
        return (0, 0, 0)
    input_raw = usage_block.get(USAGE_INPUT_TOKENS)
    output_raw = usage_block.get(USAGE_OUTPUT_TOKENS)
    total_raw = usage_block.get(USAGE_TOTAL_TOKENS)
    input_tokens = int(input_raw) if isinstance(input_raw, (int, float)) else 0
    output_tokens = int(output_raw) if isinstance(output_raw, (int, float)) else 0
    total_tokens = (
        int(total_raw) if isinstance(total_raw, (int, float)) else input_tokens + output_tokens
    )
    return (input_tokens, output_tokens, total_tokens)


def _extract_token_axes(
    usage_block: Any,
    input_tokens_details: Mapping[str, Any] | None,
    output_tokens_details: Mapping[str, Any] | None,
) -> OpenAIImageTokenAxes:
    """Project the Azure gpt-image usage block onto typed billing axes.

    Azure reports ``output_tokens_details{image_tokens, text_tokens}``;
    ``text_tokens`` lands on the text-output axis (usually ``0``).
    """
    if not isinstance(usage_block, Mapping):
        return UNREPORTED_OPENAI_AXES
    return openai_image_token_axes(
        input_tokens=coerce_token_count(usage_block.get(USAGE_INPUT_TOKENS)),
        output_tokens=coerce_token_count(usage_block.get(USAGE_OUTPUT_TOKENS)),
        input_tokens_details=input_tokens_details,
        output_tokens_details=output_tokens_details,
    )


def _extract_usage_details(usage_block: Any, field: str) -> dict[str, Any] | None:
    if not isinstance(usage_block, Mapping):
        return None
    details = usage_block.get(field)
    return dict(details) if isinstance(details, Mapping) else None
