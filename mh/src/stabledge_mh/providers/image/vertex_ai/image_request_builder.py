"""Hub → Vertex AI ``google.genai`` request builder.

Migrated from
``vertex_ai_backend/app/gateways/vertex_image_gateway.py`` (`_build_contents`
/ `_build_config`). The hub adapter consumes the unified
``ImageGenerationRequest`` and ``RelayContext``; this module translates
them into ``google.genai.types.Content`` / ``GenerateContentConfig``.

Reference image handling (locked by ``provider接入规范.md`` §6 rule 4):

* ``image_urls`` accepts both ``http(s)://`` URLs and
  ``data:image/<mime>;base64,...`` URIs.
* The builder resolves both forms eagerly: URL fetch through a caller-
  supplied ``httpx.AsyncClient`` (so tests can use ``MockTransport``),
  base64 decode in-memory.
* Each resolved reference becomes a ``Part.from_bytes`` chunk attached
  to the ``user`` role; the prompt is a single ``Part.from_text`` part
  preceding the references. The order matches the source backend.

Vertex-specific knobs (``aspect_ratio`` / ``image_size`` /
``response_modalities``) are read in priority order:

1. The hub request's per-call values (``aspect_ratio``, ``size``).
2. The model's ``default_params`` (passed in via the adapter from the
   YAML registry).
3. Built-in fallbacks (``"1:1"`` / ``"1K"`` / ``["TEXT", "IMAGE"]``).

When ``aspect_ratio="auto"`` the hub intentionally omits
``aspect_ratio`` from ``ImageConfig`` so Gemini can follow the official
default: keep the input image dimensions when a reference is supplied,
otherwise fall back to a square output. This avoids forcing every
Vertex edit into ``1:1``.

The hub ``size`` field accepts both Vertex tier short codes (``512`` /
``1K`` / ``2K`` / ``4K``) and concrete ``WIDTHxHEIGHT`` pixel strings
(``1024x1024``). The YAML ``preset_sizes_by_tier`` table holds
``WIDTHxHEIGHT`` values under their parent tier keys, so a posted
``WxH`` is reverse-mapped to the parent tier short code that
``ImageConfig.image_size`` accepts. Short codes pass through verbatim;
unknown ``WxH`` (not present in the preset table) and any other
malformed input fall back to the model default and are logged for
diagnostics.
"""

from __future__ import annotations

import base64
import logging
import re
from dataclasses import dataclass, field
from typing import Any

import httpx

from stabledge_mh.config.constants import IMAGE_GENERATION_LOGGER
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.providers.image.vertex_ai.vertex_ai_constants import (
    DEFAULT_REFERENCE_MIME,
    DEFAULT_RESPONSE_MODALITIES,
    EXTRA_VERTEX_INCLUDE_THOUGHTS,
    EXTRA_VERTEX_NAMESPACE,
    EXTRA_VERTEX_THINKING_LEVEL,
)

logger = logging.getLogger(IMAGE_GENERATION_LOGGER)

_DATA_URI_RE = re.compile(
    r"^data:(?P<mime>[\w/+.-]+);base64,(?P<payload>.+)$",
    re.DOTALL,
)
# Vertex ``ImageConfig`` accepts enumerated identifiers. Gemini 3.1
# Flash additionally accepts ``512`` (0.5K); Gemini 3 Pro accepts
# 1K/2K/4K. The same short codes also appear as the parent ``tier``
# keys in YAML ``preset_sizes_by_tier``, which lets the reverse lookup
# below treat the parent key as both UI tier label and SDK short code.
_VERTEX_IMAGE_SIZE_PATTERN = re.compile(r"^(512|[124]K)$")
# A canonical pixel-string shape; the loose form (``W x H``,
# ``W*H``, etc.) is normalised by :func:`_normalise_pixel_size` before
# the lookup.
_PIXEL_SIZE_PATTERN = re.compile(r"^\d{2,5}x\d{2,5}$")


@dataclass(slots=True)
class ResolvedReferenceImage:
    """One reference image resolved into raw bytes + MIME for the SDK."""

    mime_type: str
    data: bytes


@dataclass(slots=True)
class GeminiImageRequest:
    """SDK-shaped request after request-builder normalization."""

    model: str
    contents: list[Any] = field(default_factory=list)
    config: Any = None


def build_gemini_content_payload(
    *,
    request: ImageGenerationRequest,
    resolved_references: list[ResolvedReferenceImage],
    default_params: dict[str, Any] | None,
    size_constraints: dict[str, Any] | None,
) -> dict[str, Any]:
    """Build the Gemini REST ``generateContent`` payload used by Poixe."""
    aspect_ratio = resolve_aspect_ratio(request=request, default_params=default_params)
    image_size = resolve_image_size(
        request=request,
        default_params=default_params,
        size_constraints=size_constraints,
    )
    parts: list[dict[str, Any]] = [{"text": request.prompt}]
    for reference in resolved_references:
        parts.append(
            {
                "inlineData": {
                    "mimeType": reference.mime_type,
                    "data": base64.b64encode(reference.data).decode("ascii"),
                }
            }
        )
    image_config: dict[str, Any] = {"imageSize": image_size}
    if aspect_ratio is not None:
        image_config["aspectRatio"] = aspect_ratio
    return {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "responseModalities": ["Text", "Image"],
            "imageConfig": image_config,
        },
    }


def resolve_aspect_ratio(
    *, request: ImageGenerationRequest, default_params: dict[str, Any] | None
) -> str | None:
    """Resolve the SDK ``aspect_ratio`` from request + model defaults.

    Hub's ``aspect_ratio="auto"`` means "let Gemini decide". We return
    ``None`` so the builder omits the field from ``ImageConfig`` rather
    than forcing YAML's historical ``1:1`` default.
    """
    if request.aspect_ratio and request.aspect_ratio.lower() != "auto":
        return request.aspect_ratio
    return None


def resolve_image_size(
    *,
    request: ImageGenerationRequest,
    default_params: dict[str, Any] | None,
    size_constraints: dict[str, Any] | None = None,
) -> str:
    """Resolve the SDK ``image_size`` enum identifier.

    Vertex ``ImageConfig`` accepts ``512`` / ``1K`` / ``2K`` / ``4K``
    short codes. To present a uniform ``WIDTHxHEIGHT`` surface across
    every image provider, hub callers POST concrete pixel values pulled
    straight from ``preset_sizes_by_tier[tier][ratio]``. The YAML
    parent ``tier`` key is the SDK short code, so the reverse lookup
    is "find which tier the posted ``WxH`` belongs to and return that
    parent key".

    Resolution order:

    * Empty / ``auto`` → fall through to defaults.
    * Short-code match (``512`` / ``1K`` / ``2K`` / ``4K``) → pass
      through verbatim. Keeps backward compatibility with internal
      callers that still pass tier shorthand.
    * ``WIDTHxHEIGHT`` (after a tolerant normalise) found in
      ``size_constraints["preset_sizes_by_tier"][tier].values()`` →
      return that ``tier`` parent key.
    * Anything else → log + fall back to ``default_params.image_size``
      / ``default_params.size`` / ``"1K"``.

    The lookup is intentionally a flat scan over tiers because a model
    YAML rarely lists more than five tiers and a few dozen ratios; the
    resulting map is always small enough that an O(N·M) walk on every
    request is cheaper than maintaining a precomputed inverse index.
    """
    raw = (request.size or "").strip()
    if raw.lower() == "auto":
        raw = ""
    if raw and _VERTEX_IMAGE_SIZE_PATTERN.match(raw):
        return raw
    if raw:
        normalised = _normalise_pixel_size(raw)
        if normalised:
            tier = _lookup_tier_for_pixel_size(
                pixel_size=normalised, size_constraints=size_constraints
            )
            if tier is not None:
                return tier
        logger.debug(
            "vertex_ai request size=%r not in %s and not present in "
            "preset_sizes_by_tier; falling back to default",
            raw,
            ("512", "1K", "2K", "4K"),
        )
    if default_params:
        candidate = default_params.get("image_size")
        if isinstance(candidate, str) and candidate:
            return candidate
        # ``default_params.size`` mirrors the unified YAML default
        # surface; older Vertex YAMLs use ``size`` rather than the
        # SDK-specific ``image_size`` key, so honour both before
        # collapsing to the hard-coded ``"1K"`` floor.
        fallback_size = default_params.get("size")
        if (
            isinstance(fallback_size, str)
            and fallback_size
            and _VERTEX_IMAGE_SIZE_PATTERN.match(fallback_size)
        ):
            return fallback_size
    return "1K"


def _normalise_pixel_size(raw: str) -> str | None:
    """Return the canonical ``WIDTHxHEIGHT`` form for ``raw`` or ``None``.

    Accepts the same lenient input shape as the Azure validator (case
    insensitive, ``*`` / ``:`` treated as ``x``) so the surface is
    consistent across providers.
    """
    cleaned = raw.strip().lower().replace(" ", "")
    cleaned = cleaned.replace("*", "x").replace(":", "x")
    if _PIXEL_SIZE_PATTERN.match(cleaned):
        return cleaned
    return None


def _lookup_tier_for_pixel_size(
    *,
    pixel_size: str,
    size_constraints: dict[str, Any] | None,
) -> str | None:
    """Return the parent tier key whose ratio map contains ``pixel_size``.

    The match is case-insensitive on the value side because YAML may
    legitimately use ``"1024X1024"`` despite the convention; that path
    just keeps the lookup robust without forcing every YAML to be
    re-canonicalised. Returns ``None`` when ``size_constraints`` is
    missing, malformed, or does not list ``pixel_size`` under any tier.
    """
    if not size_constraints:
        return None
    preset = size_constraints.get("preset_sizes_by_tier")
    if not isinstance(preset, dict):
        return None
    needle = pixel_size.lower()
    for tier_key, ratio_map in preset.items():
        if not isinstance(tier_key, str) or not isinstance(ratio_map, dict):
            continue
        for value in ratio_map.values():
            if isinstance(value, str) and value.lower() == needle:
                return tier_key
    return None


def resolve_response_modalities(*, default_params: dict[str, Any] | None) -> list[str]:
    """Resolve ``response_modalities``; falls back to the constant default."""
    if default_params:
        candidate = default_params.get("response_modalities")
        if isinstance(candidate, list) and all(
            isinstance(item, str) and item for item in candidate
        ):
            return list(candidate)
    return list(DEFAULT_RESPONSE_MODALITIES)


def vertex_extra(request: ImageGenerationRequest) -> dict[str, Any]:
    """Return the ``extra.vertex.*`` namespace as a dict (empty when absent).

    The adapter accepts ``extra.vertex.thinking_level`` /
    ``extra.vertex.include_thoughts`` for forward compatibility but
    intentionally does NOT forward them to the SDK (matches
    ``vertex_ai_backend`` current behaviour).
    """
    extra = request.extra.get(EXTRA_VERTEX_NAMESPACE)
    return extra if isinstance(extra, dict) else {}


def log_unsupported_vertex_extras(extras: dict[str, Any]) -> None:
    """Diagnostic-only logging when the request carries unsupported keys."""
    for key in (EXTRA_VERTEX_THINKING_LEVEL, EXTRA_VERTEX_INCLUDE_THOUGHTS):
        if key in extras:
            logger.debug(
                "vertex_ai adapter received extra.vertex.%s=%r; not "
                "forwarded to google.genai (Gemini image preview rejects "
                "thinking_config); see MODELS.md for the deferral note.",
                key,
                extras[key],
            )


def build_gemini_image_request(
    *,
    types: Any,
    request: ImageGenerationRequest,
    provider_model: str,
    resolved_references: list[ResolvedReferenceImage],
    default_params: dict[str, Any] | None,
    size_constraints: dict[str, Any] | None = None,
) -> GeminiImageRequest:
    """Translate the hub request into a Gemini ``GenerateContentConfig`` call.

    :param types: ``google.genai.types`` module (passed in to keep the
        builder importable when the SDK is absent).
    :param request: hub-side ``ImageGenerationRequest``; ``image_urls``
        must already be resolved into ``resolved_references``.
    :param provider_model: vendor-side model identifier.
    :param resolved_references: reference images already decoded /
        downloaded by ``resolve_reference_images``.
    :param default_params: per-model YAML defaults (may be ``None``).
    :param size_constraints: per-model YAML ``size_constraints`` (may
        be ``None``). Used by :func:`resolve_image_size` to reverse-map
        a posted ``WIDTHxHEIGHT`` to the parent tier short code.
    """
    extras = vertex_extra(request)
    log_unsupported_vertex_extras(extras)

    aspect_ratio = resolve_aspect_ratio(request=request, default_params=default_params)
    image_size = resolve_image_size(
        request=request,
        default_params=default_params,
        size_constraints=size_constraints,
    )
    response_modalities = resolve_response_modalities(default_params=default_params)

    image_config_kwargs: dict[str, str] = {"image_size": image_size}
    if aspect_ratio is not None:
        image_config_kwargs["aspect_ratio"] = aspect_ratio
    image_config = types.ImageConfig(**image_config_kwargs)
    config = types.GenerateContentConfig(
        response_modalities=response_modalities,
        image_config=image_config,
    )

    parts: list[Any] = [types.Part.from_text(text=request.prompt)]
    for ref in resolved_references:
        parts.append(types.Part.from_bytes(data=ref.data, mime_type=ref.mime_type))
    contents = [types.Content(role="user", parts=parts)]

    return GeminiImageRequest(model=provider_model, contents=contents, config=config)


async def resolve_reference_images(
    *,
    request: ImageGenerationRequest,
    http_client: httpx.AsyncClient,
) -> list[ResolvedReferenceImage]:
    """Resolve every entry in ``request.image_urls`` to bytes + MIME.

    :raises ValidationException: when a URI is malformed (bad
        ``data:`` URI, unknown scheme).
    :raises ProviderException: when the upstream URL fetch fails or
        returns a non-2xx response (mapped to ``REFERENCE_IMAGE_FETCH_FAILED``).
    """
    resolved: list[ResolvedReferenceImage] = []
    for source in request.image_urls:
        resolved.append(await _resolve_single_reference(source=source, http_client=http_client))
    return resolved


async def _resolve_single_reference(
    *,
    source: str,
    http_client: httpx.AsyncClient,
) -> ResolvedReferenceImage:
    if not source or not isinstance(source, str):
        raise ValidationException(
            "image_urls entries must be non-empty strings",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    cleaned = source.strip()
    match = _DATA_URI_RE.match(cleaned)
    if match is not None:
        mime = match.group("mime") or DEFAULT_REFERENCE_MIME
        try:
            data = base64.b64decode(match.group("payload"), validate=True)
        except (ValueError, TypeError) as exc:
            raise ValidationException(
                "image_urls data URI has malformed base64 payload",
                code=ErrorCodeEnum.VALIDATION_ERROR,
            ) from exc
        return ResolvedReferenceImage(mime_type=mime, data=data)

    if not cleaned.startswith(("http://", "https://")):
        raise ValidationException(
            (f"image_urls entries must be http(s) URLs or data URIs; got {cleaned[:32]!r}"),
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )

    try:
        response = await http_client.get(cleaned)
    except httpx.HTTPError as exc:
        raise ProviderException(
            message=f"failed to fetch reference image from {cleaned!r}: {exc}",
            code=ErrorCodeEnum.REFERENCE_IMAGE_FETCH_FAILED,
        ) from exc
    if response.status_code >= 400:
        raise ProviderException(
            message=(
                f"reference image fetch returned HTTP {response.status_code} from {cleaned!r}"
            ),
            code=ErrorCodeEnum.REFERENCE_IMAGE_FETCH_FAILED,
        )
    mime = (
        response.headers.get("content-type", DEFAULT_REFERENCE_MIME).split(";")[0].strip()
        or DEFAULT_REFERENCE_MIME
    )
    return ResolvedReferenceImage(mime_type=mime, data=response.content)
