"""Vertex AI ``GenerateContentResponse`` → hub ``ImageGenerationResult``.

Migrated from
``vertex_ai_backend/app/gateways/vertex_image_gateway.py`` (`_parse_response`
/ `_extract_usage`). Returns an ``ImageGenerationResult`` whose
``images`` carry base64-encoded payloads (matching the Azure path);
URL persistence is the OSS layer's responsibility.

The parser:

* iterates over every candidate / part, skipping parts whose
  ``thought=True`` (Gemini may return chain-of-thought images that
  must NOT be surfaced to the API client);
* keeps every non-thought image (multi-image responses are exposed
  verbatim — unlike ``vertex_ai_backend`` which truncated to one,
  the hub respects ``request.n`` instead);
* concatenates non-thought text parts into ``revised_prompt`` style
  description (currently dropped on the hub envelope but logged for
  diagnostics);
* aggregates ``usage_metadata`` into the hub ``ImageUsage`` shape
  (token counters, since Vertex does not expose per-image counts).

Safety dispatch
~~~~~~~~~~~~~~~

Gemini image preview models may return HTTP 200 with **no usable
``inline_data``** when the request or the model output is blocked by
Responsible AI / safety filters. The signal arrives on one of two
channels:

* ``response.prompt_feedback.block_reason`` — input was rejected
  before any image was generated (e.g. ``SAFETY``,
  ``PROHIBITED_CONTENT``).
* per-candidate ``finish_reason`` — output was filtered after
  generation (``SAFETY`` / ``RECITATION`` / ``BLOCKLIST`` /
  ``PROHIBITED_CONTENT`` / ``SPII`` / ``IMAGE_SAFETY``).

The parser inspects these signals **before** the empty-items
fallback and raises :class:`NonRetryableProviderException` with
``IMAGE_CONTENT_FILTERED`` (HTTP 422). The fallback path keeps the
existing ``IMAGE_OUTPUT_MALFORMED`` (HTTP 502) semantics for genuine
protocol-shape issues (no candidates, all-thought, etc.). This split
is what lets downstream services (CAB, frontends) localize a
"prompt 不合规" message instead of the misleading "image provider
returned a malformed response" coming from the generic 502 branch.
"""

from __future__ import annotations

import base64
import logging
import time
from dataclasses import dataclass
from http import HTTPStatus
from typing import Any

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.enums.provider_enum import ProviderEnum
from stabledge_mh.domain.exceptions.retryable import NonRetryableProviderException
from stabledge_mh.domain.models.image_generation_result import (
    ImageGenerationResult,
    ImageItem,
    ImageUsage,
)
from stabledge_mh.providers.image.token_usage import coerce_token_count, split_input_tokens

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

_USAGE_PROMPT_TOKEN_COUNT = "prompt_token_count"
_USAGE_CANDIDATES_TOKEN_COUNT = "candidates_token_count"
_USAGE_TOTAL_TOKEN_COUNT = "total_token_count"
_USAGE_THOUGHTS_TOKEN_COUNT = "thoughts_token_count"
_USAGE_CACHED_CONTENT_TOKEN_COUNT = "cached_content_token_count"
_USAGE_PROMPT_TOKENS_DETAILS = "prompt_tokens_details"
_USAGE_CACHE_TOKENS_DETAILS = "cache_tokens_details"
_MODALITY_IMAGE = "IMAGE"

# Safety-related ``FinishReason`` values from ``google.genai.types``.
# Membership in this set means "model produced no image because the
# request or the output was blocked by Responsible AI / safety
# policies"; this is a fundamentally different failure mode from a
# malformed envelope and must map to ``IMAGE_CONTENT_FILTERED`` (422).
# Reference: ``google.genai.types.FinishReason`` enum.
_SAFETY_FINISH_REASONS: frozenset[str] = frozenset(
    {
        "SAFETY",
        "RECITATION",
        "BLOCKLIST",
        "PROHIBITED_CONTENT",
        "SPII",
        "IMAGE_SAFETY",
    }
)

# Max characters echoed back from the model's natural-language refusal
# (collected from non-thought text parts). Kept short so the exception
# message stays bounded; full text remains in ``description_parts``
# logging at DEBUG level for ops triage.
_SAFETY_DESCRIPTION_MAX_CHARS = 200


def parse_response(
    *,
    response: Any,
    provider_model: str,
    aspect_ratio: str,
    canonical_size: str,
    quality: str,
) -> ImageGenerationResult:
    """Normalize a Gemini SDK response into the hub envelope.

    :raises NonRetryableProviderException: when the response carries
        no usable image (mapped to ``IMAGE_OUTPUT_MALFORMED`` / 502)
        or when an inline payload cannot be decoded.
    """
    candidates = list(getattr(response, "candidates", None) or [])
    description_parts: list[str] = []
    items: list[ImageItem] = []
    thought_image_count = 0

    for candidate in candidates:
        content = getattr(candidate, "content", None)
        if content is None:
            continue
        for part in getattr(content, "parts", None) or []:
            is_thought = bool(getattr(part, "thought", False))

            text = getattr(part, "text", None)
            if text:
                if not is_thought:
                    description_parts.append(text)
                continue

            inline = getattr(part, "inline_data", None)
            if inline is None:
                continue
            if is_thought:
                thought_image_count += 1
                continue

            data = getattr(inline, "data", None)
            mime = getattr(inline, "mime_type", None) or "image/png"
            if data is None:
                continue
            payload = _coerce_inline_to_base64(data=data)
            items.append(ImageItem(b64_json=payload))
            _ = mime  # carried in the b64 payload itself; logged only

    if thought_image_count:
        logger.info(
            "vertex_ai response filtered %d thought image(s)",
            thought_image_count,
        )

    if not items:
        block_reason = _extract_prompt_block_reason(response)
        safety_finish = _first_safety_finish_reason(candidates)
        if block_reason or safety_finish:
            raise NonRetryableProviderException(
                message=_safety_block_message(
                    block_reason=block_reason,
                    safety_finish=safety_finish,
                    description_parts=description_parts,
                ),
                code=ErrorCodeEnum.IMAGE_CONTENT_FILTERED,
                status_code=HTTPStatus.UNPROCESSABLE_ENTITY,
            )
        raise NonRetryableProviderException(
            message=(
                "vertex_ai response did not contain any usable image data; "
                f"candidates={len(candidates)}"
            ),
            code=ErrorCodeEnum.IMAGE_OUTPUT_MALFORMED,
            status_code=HTTPStatus.BAD_GATEWAY,
        )

    if description_parts:
        logger.debug(
            "vertex_ai response carried %d non-thought text part(s)",
            len(description_parts),
        )

    input_tokens, output_tokens, total_tokens = _extract_usage_tokens(response)
    raw_usage = _extract_raw_usage(response)
    thoughts_tokens = int((raw_usage or {}).get(_USAGE_THOUGHTS_TOKEN_COUNT, 0) or 0)
    axes = _extract_token_axes(response)
    usage = ImageUsage(
        n_images=len(items),
        aspect_ratio=aspect_ratio,
        size=canonical_size,
        quality=quality,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        total_tokens=total_tokens,
        output_tokens_details={"thoughts_tokens": thoughts_tokens},
        raw_usage=raw_usage,
        text_input_tokens=axes.text_input_tokens,
        image_input_tokens=axes.image_input_tokens,
        cached_input_tokens=axes.cached_input_tokens,
        image_output_tokens=axes.image_output_tokens,
        thoughts_tokens=axes.thoughts_tokens,
        token_usage_reported=axes.token_usage_reported,
    )

    return ImageGenerationResult(
        provider=ProviderEnum.VERTEX_AI.value,
        model=provider_model,
        images=items,
        usage=usage,
        created=int(time.time()),
    )


def parse_gemini_content_response(
    *,
    response: dict[str, Any],
    provider_model: str,
    aspect_ratio: str,
    canonical_size: str,
    quality: str,
) -> ImageGenerationResult:
    """Parse a Gemini REST JSON envelope through the canonical SDK parser."""
    return parse_response(
        response=_GeminiRestObject(response),
        provider_model=provider_model,
        aspect_ratio=aspect_ratio,
        canonical_size=canonical_size,
        quality=quality,
    )


class _GeminiRestObject:
    """Small camelCase-to-snake_case adapter for Gemini REST JSON."""

    def __init__(self, value: dict[str, Any]) -> None:
        self._value = value

    def __getattr__(self, name: str) -> Any:
        key = _snake_to_camel(name)
        value = self._value.get(key, self._value.get(name))
        return _wrap_rest_value(value)


def _wrap_rest_value(value: Any) -> Any:
    if isinstance(value, dict):
        return _GeminiRestObject(value)
    if isinstance(value, list):
        return [_wrap_rest_value(item) for item in value]
    return value


def _snake_to_camel(name: str) -> str:
    head, *tail = name.split("_")
    return head + "".join(part.capitalize() for part in tail)


def _normalize_finish_reason(value: Any) -> str:
    """Coerce a ``FinishReason`` enum / string / ``None`` to uppercase string.

    ``google.genai`` represents finish_reason differently across SDK
    versions (``Enum`` instance, ``Enum.name``, lowercase string).
    Normalize everything to its uppercase ``.name``-style form so the
    safety check uses one comparison surface.
    """
    if value is None:
        return ""
    name = getattr(value, "name", None)
    if isinstance(name, str) and name:
        return name.upper()
    return str(value).upper()


def _first_safety_finish_reason(candidates: list[Any]) -> str:
    """Return the first candidate's safety-related ``finish_reason``.

    Returns the canonical uppercase string (e.g. ``"IMAGE_SAFETY"``)
    when any candidate carries a finish_reason in
    :data:`_SAFETY_FINISH_REASONS`. Returns ``""`` otherwise — including
    when ``finish_reason`` is ``STOP`` / ``MAX_TOKENS`` / unspecified.
    """
    for candidate in candidates:
        normalized = _normalize_finish_reason(getattr(candidate, "finish_reason", None))
        if normalized in _SAFETY_FINISH_REASONS:
            return normalized
    return ""


def _extract_prompt_block_reason(response: Any) -> str:
    """Return ``response.prompt_feedback.block_reason`` as uppercase string.

    Returns ``""`` when the SDK did not attach a ``prompt_feedback``
    block (the common happy path) or when ``block_reason`` is the
    enum's unspecified value.
    """
    feedback = getattr(response, "prompt_feedback", None)
    if feedback is None:
        return ""
    reason = _normalize_finish_reason(getattr(feedback, "block_reason", None))
    if not reason or reason in {"BLOCK_REASON_UNSPECIFIED", "UNSPECIFIED"}:
        return ""
    return reason


def _safety_block_message(
    *,
    block_reason: str,
    safety_finish: str,
    description_parts: list[str],
) -> str:
    """Build a hub-side exception message that surfaces the safety signal.

    The message stays English (hub is i18n-agnostic; localization
    happens in CAB / frontend). It always carries the canonical reason
    code and an optional truncated copy of the model's refusal text,
    so ops can correlate hub logs with upstream behaviour without
    re-running the request.
    """
    reason_parts: list[str] = []
    if block_reason:
        reason_parts.append(f"prompt_feedback.block_reason={block_reason}")
    if safety_finish:
        reason_parts.append(f"candidate.finish_reason={safety_finish}")
    reason_blob = " ".join(reason_parts) or "safety-block"
    base = f"image request or result was rejected by content safety filters ({reason_blob})"
    refusal = " ".join(part.strip() for part in description_parts if part).strip()
    if not refusal:
        return base
    truncated = refusal[:_SAFETY_DESCRIPTION_MAX_CHARS]
    suffix = "…" if len(refusal) > _SAFETY_DESCRIPTION_MAX_CHARS else ""
    return f"{base}; upstream_text={truncated}{suffix}"


def _coerce_inline_to_base64(*, data: Any) -> str:
    """Coerce ``inline_data.data`` (bytes or str) into a base64 string.

    :raises NonRetryableProviderException: when the payload is neither
        bytes nor a base64-decodable string.
    """
    if isinstance(data, (bytes, bytearray)):
        return base64.b64encode(bytes(data)).decode("ascii")
    if isinstance(data, str):
        try:
            decoded = base64.b64decode(data, validate=True)
        except (ValueError, TypeError) as exc:
            raise NonRetryableProviderException(
                message=f"vertex_ai inline_data has malformed base64 payload: {exc}",
                code=ErrorCodeEnum.IMAGE_OUTPUT_MALFORMED,
                status_code=HTTPStatus.BAD_GATEWAY,
            ) from exc
        return base64.b64encode(decoded).decode("ascii")
    raise NonRetryableProviderException(
        message=(f"vertex_ai inline_data has unsupported payload type: {type(data).__name__}"),
        code=ErrorCodeEnum.IMAGE_OUTPUT_MALFORMED,
        status_code=HTTPStatus.BAD_GATEWAY,
    )


def _extract_usage_tokens(response: Any) -> tuple[int, int, int]:
    usage = getattr(response, "usage_metadata", None)
    if usage is None:
        return (0, 0, 0)
    prompt = getattr(usage, _USAGE_PROMPT_TOKEN_COUNT, None)
    candidates = getattr(usage, _USAGE_CANDIDATES_TOKEN_COUNT, None)
    total = getattr(usage, _USAGE_TOTAL_TOKEN_COUNT, None)
    input_tokens = int(prompt) if isinstance(prompt, (int, float)) else 0
    output_tokens = int(candidates) if isinstance(candidates, (int, float)) else 0
    total_tokens = int(total) if isinstance(total, (int, float)) else input_tokens + output_tokens
    return (input_tokens, output_tokens, total_tokens)


@dataclass(frozen=True, slots=True)
class _GeminiTokenAxes:
    text_input_tokens: int = 0
    image_input_tokens: int = 0
    cached_input_tokens: int = 0
    image_output_tokens: int = 0
    thoughts_tokens: int = 0
    token_usage_reported: bool = False


def _extract_token_axes(response: Any) -> _GeminiTokenAxes:
    """Project Gemini ``usage_metadata`` onto the typed billing axes.

    * ``image_output_tokens`` = ``candidates_token_count`` (Gemini bills
      thinking separately via ``thoughts_token_count``).
    * the prompt is split by ``prompt_tokens_details`` modality when the
      SDK provides it; otherwise the whole prompt is treated as text.
    * ``cached_content_token_count`` is a subset of the prompt and is
      removed from the text / image axes (see
      :func:`app.providers.image.token_usage.split_input_tokens`).
    * missing ``usage_metadata`` (or a missing prompt / candidates
      counter) yields ``token_usage_reported=False``.
    """
    usage = getattr(response, "usage_metadata", None)
    if usage is None:
        return _GeminiTokenAxes()
    prompt = coerce_token_count(getattr(usage, _USAGE_PROMPT_TOKEN_COUNT, None))
    candidates = coerce_token_count(getattr(usage, _USAGE_CANDIDATES_TOKEN_COUNT, None))
    if prompt is None or candidates is None:
        return _GeminiTokenAxes()
    thoughts = coerce_token_count(getattr(usage, _USAGE_THOUGHTS_TOKEN_COUNT, None)) or 0
    cached = coerce_token_count(getattr(usage, _USAGE_CACHED_CONTENT_TOKEN_COUNT, None)) or 0
    modality_prompt = _modality_token_counts(getattr(usage, _USAGE_PROMPT_TOKENS_DETAILS, None))
    if modality_prompt is None:
        gross_text, gross_image = prompt, 0
    else:
        gross_image = modality_prompt.get(_MODALITY_IMAGE, 0)
        gross_text = max(prompt - gross_image, 0)
    modality_cached = _modality_token_counts(getattr(usage, _USAGE_CACHE_TOKENS_DETAILS, None))
    cached_image: int | None = None
    cached_text: int | None = None
    if modality_cached is not None and cached:
        cached_image = min(modality_cached.get(_MODALITY_IMAGE, 0), cached)
        cached_text = cached - cached_image
    split = split_input_tokens(
        text_tokens=gross_text,
        image_tokens=gross_image,
        cached_tokens=cached,
        cached_text_tokens=cached_text,
        cached_image_tokens=cached_image,
    )
    return _GeminiTokenAxes(
        text_input_tokens=split.text_input_tokens,
        image_input_tokens=split.image_input_tokens,
        cached_input_tokens=split.cached_input_tokens,
        image_output_tokens=candidates,
        thoughts_tokens=thoughts,
        token_usage_reported=True,
    )


def _modality_token_counts(details: Any) -> dict[str, int] | None:
    """Fold a Gemini ``ModalityTokenCount`` list into ``{MODALITY: count}``."""
    if not isinstance(details, list) or not details:
        return None
    counts: dict[str, int] = {}
    for entry in details:
        modality = _normalize_finish_reason(getattr(entry, "modality", None))
        count = coerce_token_count(getattr(entry, "token_count", None))
        if not modality or count is None:
            continue
        counts[modality] = counts.get(modality, 0) + count
    return counts or None


def _extract_raw_usage(response: Any) -> dict[str, Any] | None:
    usage = getattr(response, "usage_metadata", None)
    if usage is None:
        return None
    fields = (
        _USAGE_PROMPT_TOKEN_COUNT,
        _USAGE_CANDIDATES_TOKEN_COUNT,
        _USAGE_TOTAL_TOKEN_COUNT,
        _USAGE_THOUGHTS_TOKEN_COUNT,
    )
    raw: dict[str, Any] = {}
    for field in fields:
        value = getattr(usage, field, None)
        if value is not None:
            raw[field] = value
    return raw or None
