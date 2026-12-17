"""Shared helpers that normalise provider token usage into typed axes.

Every image provider parser projects its upstream usage block into the
typed :class:`ImageUsage` billing axes (``text_input_tokens`` /
``image_input_tokens`` / ``cached_input_tokens`` /
``image_output_tokens`` / ``text_output_tokens`` / ``thoughts_tokens`` /
``token_usage_reported``). Provider-specific key names stay inside the
provider package; this module only owns the provider-neutral rules that
keep the three input axes disjoint and split the output total into
image / text output.

Output split (OpenAI Images shape, Azure + relays)
--------------------------------------------------
:func:`split_output_tokens` splits ``output_tokens`` into
``image_output_tokens`` + ``text_output_tokens``:

* ``output_tokens_details.text_tokens`` present ->
  ``text = min(text_tokens, output_tokens)`` and
  ``image = output_tokens - text``. The image axis absorbs any gap
  between the detail counters and the total, so
  ``image + text == output_tokens`` always (never over- nor
  under-billed).
* details missing, or no ``text_tokens`` -> ``text = 0`` and
  ``image = output_tokens`` (pre-0.4.5 behaviour, errs on the side of
  billing more).

The raw detail counters are kept on the result so the application
service can flag ``image_tokens + text_tokens != output_tokens``
upstream inconsistencies without re-reading provider dicts.

Cached-subset assumption
------------------------
OpenAI / Azure ``input_tokens_details.cached_tokens`` and Gemini
``cached_content_token_count`` are both *subsets* of the prompt total
(``input_tokens`` / ``prompt_token_count``). To avoid billing a cached
token at both the cached rate and the full rate, :func:`split_input_tokens`
removes the cached part from the text / image counters:

* when a per-modality cached split is available it is subtracted from
  the matching modality;
* otherwise cached tokens are deducted from text first and the
  remainder from image (prompt caching in practice hits the long, stable
  text prefix first).

``text + image + cached`` therefore always equals the reported prompt
total (clamped at zero).
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True, slots=True)
class ImageInputTokenSplit:
    """Disjoint input axes produced by :func:`split_input_tokens`."""

    text_input_tokens: int
    image_input_tokens: int
    cached_input_tokens: int


def coerce_token_count(value: Any) -> int | None:
    """Return ``value`` as a non-negative ``int`` or ``None`` if unusable."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return max(int(value), 0)
    return None


def first_token_count(block: Mapping[str, Any], keys: tuple[str, ...]) -> int | None:
    """Return the first usable token counter among ``keys``."""
    for key in keys:
        count = coerce_token_count(block.get(key))
        if count is not None:
            return count
    return None


def split_input_tokens(
    *,
    text_tokens: int,
    image_tokens: int,
    cached_tokens: int,
    cached_text_tokens: int | None = None,
    cached_image_tokens: int | None = None,
) -> ImageInputTokenSplit:
    """Split prompt tokens into disjoint ``(text, image, cached)`` axes.

    ``text_tokens`` / ``image_tokens`` are the provider's *gross*
    per-modality prompt counters (cached tokens included);
    ``cached_tokens`` is the gross cached counter.
    """
    text = max(int(text_tokens), 0)
    image = max(int(image_tokens), 0)
    cached = min(max(int(cached_tokens), 0), text + image)

    if cached_text_tokens is not None or cached_image_tokens is not None:
        cached_text = min(max(int(cached_text_tokens or 0), 0), text)
        cached_image = min(max(int(cached_image_tokens or 0), 0), image)
        return ImageInputTokenSplit(
            text_input_tokens=text - cached_text,
            image_input_tokens=image - cached_image,
            cached_input_tokens=cached_text + cached_image,
        )

    from_text = min(cached, text)
    from_image = cached - from_text
    return ImageInputTokenSplit(
        text_input_tokens=text - from_text,
        image_input_tokens=image - from_image,
        cached_input_tokens=cached,
    )


# OpenAI Images usage keys (Azure gpt-image and OpenAI-compatible relay
# channels share this shape).
_OPENAI_DETAIL_TEXT_KEYS: tuple[str, ...] = ("text_tokens", "textTokens")
_OPENAI_DETAIL_IMAGE_KEYS: tuple[str, ...] = ("image_tokens", "imageTokens")
_OPENAI_DETAIL_CACHED_KEYS: tuple[str, ...] = ("cached_tokens", "cachedTokens")
_OPENAI_CACHED_DETAILS_KEYS: tuple[str, ...] = (
    "cached_tokens_details",
    "cachedTokensDetails",
)


@dataclass(frozen=True, slots=True)
class ImageOutputTokenSplit:
    """Disjoint output axes produced by :func:`split_output_tokens`.

    ``reported_image_tokens`` / ``reported_text_tokens`` are the raw
    ``output_tokens_details`` counters (``None`` = key absent); they are
    diagnostics only and never billed directly.
    """

    image_output_tokens: int
    text_output_tokens: int
    reported_image_tokens: int | None
    reported_text_tokens: int | None


def split_output_tokens(
    *,
    output_tokens: int,
    detail_image_tokens: int | None,
    detail_text_tokens: int | None,
) -> ImageOutputTokenSplit:
    """Split ``output_tokens`` into ``(image, text)`` output axes.

    See the module docstring: with ``text_tokens`` reported the text axis
    is ``min(text_tokens, output_tokens)`` and the image axis takes the
    rest; without it the whole total stays on the image axis.
    ``image + text == output_tokens`` in every case.
    """
    total = max(int(output_tokens), 0)
    if detail_text_tokens is None:
        text = 0
    else:
        text = min(max(int(detail_text_tokens), 0), total)
    return ImageOutputTokenSplit(
        image_output_tokens=total - text,
        text_output_tokens=text,
        reported_image_tokens=detail_image_tokens,
        reported_text_tokens=detail_text_tokens,
    )


@dataclass(frozen=True, slots=True)
class OpenAIImageTokenAxes:
    """Typed axes extracted from an OpenAI Images ``usage`` block.

    ``output_detail_image_tokens`` / ``output_detail_text_tokens`` are the
    raw ``output_tokens_details`` counters (``None`` = absent), kept for
    the upstream-consistency warning only.
    """

    text_input_tokens: int
    image_input_tokens: int
    cached_input_tokens: int
    image_output_tokens: int
    thoughts_tokens: int
    token_usage_reported: bool
    text_output_tokens: int = 0
    output_detail_image_tokens: int | None = None
    output_detail_text_tokens: int | None = None


UNREPORTED_OPENAI_AXES = OpenAIImageTokenAxes(
    text_input_tokens=0,
    image_input_tokens=0,
    cached_input_tokens=0,
    image_output_tokens=0,
    thoughts_tokens=0,
    token_usage_reported=False,
    text_output_tokens=0,
)


def openai_image_token_axes(
    *,
    input_tokens: int | None,
    output_tokens: int | None,
    input_tokens_details: Mapping[str, Any] | None,
    output_tokens_details: Mapping[str, Any] | None = None,
) -> OpenAIImageTokenAxes:
    """Normalise an OpenAI Images usage block into typed axes.

    ``token_usage_reported`` is ``True`` only when both ``input_tokens``
    and ``output_tokens`` were numeric. ``output_tokens`` is split by
    :func:`split_output_tokens`: ``output_tokens_details.text_tokens``
    (when reported) goes to ``text_output_tokens`` and the rest stays
    image output; without ``text_tokens`` the whole total is image
    output, identical to the pre-0.4.5 calculator. gpt-image reports no
    separate thinking axis.
    """
    if input_tokens is None or output_tokens is None:
        return UNREPORTED_OPENAI_AXES
    output_details: Mapping[str, Any] = output_tokens_details or {}
    output_split = split_output_tokens(
        output_tokens=output_tokens,
        detail_image_tokens=first_token_count(output_details, _OPENAI_DETAIL_IMAGE_KEYS),
        detail_text_tokens=first_token_count(output_details, _OPENAI_DETAIL_TEXT_KEYS),
    )
    details: Mapping[str, Any] = input_tokens_details or {}
    detail_text = first_token_count(details, _OPENAI_DETAIL_TEXT_KEYS)
    detail_image = first_token_count(details, _OPENAI_DETAIL_IMAGE_KEYS)
    cached = first_token_count(details, _OPENAI_DETAIL_CACHED_KEYS) or 0
    if detail_text is None and detail_image is None:
        # No modality split: treat the whole prompt as text.
        gross_text, gross_image = input_tokens, 0
    else:
        gross_image = detail_image or 0
        gross_text = detail_text if detail_text is not None else max(input_tokens - gross_image, 0)
    cached_text: int | None = None
    cached_image: int | None = None
    for key in _OPENAI_CACHED_DETAILS_KEYS:
        cached_details = details.get(key)
        if isinstance(cached_details, Mapping):
            cached_text = first_token_count(cached_details, _OPENAI_DETAIL_TEXT_KEYS)
            cached_image = first_token_count(cached_details, _OPENAI_DETAIL_IMAGE_KEYS)
            break
    split = split_input_tokens(
        text_tokens=gross_text,
        image_tokens=gross_image,
        cached_tokens=cached,
        cached_text_tokens=cached_text,
        cached_image_tokens=cached_image,
    )
    return OpenAIImageTokenAxes(
        text_input_tokens=split.text_input_tokens,
        image_input_tokens=split.image_input_tokens,
        cached_input_tokens=split.cached_input_tokens,
        image_output_tokens=output_split.image_output_tokens,
        thoughts_tokens=0,
        token_usage_reported=True,
        text_output_tokens=output_split.text_output_tokens,
        output_detail_image_tokens=output_split.reported_image_tokens,
        output_detail_text_tokens=output_split.reported_text_tokens,
    )
