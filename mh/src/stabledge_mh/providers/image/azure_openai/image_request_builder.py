"""Hub → Azure REST request builders.

Migrated from
``azure_openai_backend/app/gateways/_image_request_builder.py``. The
hub adapter consumes the unified ``ImageGenerationRequest`` and
``RelayContext``; this module translates them into Azure's JSON body
(generations) and multipart form (edits).

Reference image handling (locked by ``provider接入规范.md`` §6 rule 4):

* ``image_urls`` accepts both publicly-reachable URLs and
  ``data:image/<mime>;base64,...`` URIs.
* The builder resolves both forms eagerly (URL fetch with
  ``httpx.AsyncClient``; base64 decode in-memory) so the resulting
  multipart payload is independent from the request envelope's
  decoding state.
* ``mask_url`` is read from canonical ``extra.mask_url`` (string URL or
  ``data:`` URI), with ``extra.azure.mask_url`` kept as a compatibility
  fallback for pre-canonical smoke scripts. ``mask`` is **not** a
  top-level hub field.

The module is deliberately not coupled to ``httpx``; URL fetches use a
caller-supplied HTTP client so adapters can swap transport in tests via
``MockTransport``.
"""

from __future__ import annotations

import base64
import re
from dataclasses import dataclass
from typing import Any

import httpx

from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_RESPONSE_FORMAT,
    IMAGE_RESPONSE_FORMAT_B64_JSON,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.provider_exception import ProviderException
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.providers.image.azure_openai.azure_openai_constants import (
    EXTRA_AZURE_BACKGROUND,
    EXTRA_AZURE_INPUT_FIDELITY,
    EXTRA_AZURE_MASK_URL,
    EXTRA_AZURE_NAMESPACE,
    EXTRA_AZURE_OUTPUT_COMPRESSION,
    EXTRA_AZURE_OUTPUT_FORMAT,
    FIELD_BACKGROUND,
    FIELD_IMAGE_ARRAY,
    FIELD_INPUT_FIDELITY,
    FIELD_MASK,
    FIELD_MODEL,
    FIELD_N,
    FIELD_OUTPUT_COMPRESSION,
    FIELD_OUTPUT_FORMAT,
    FIELD_PROMPT,
    FIELD_QUALITY,
    FIELD_SIZE,
    PATH_DEPLOYMENTS_SEGMENT,
)

_DATA_URI_RE = re.compile(r"^data:(?P<mime>[\w/+.-]+);base64,(?P<payload>.+)$", re.DOTALL)
_DEFAULT_MIME = "image/png"
_DEFAULT_REFERENCE_FILENAME_FORMAT = "reference_{index}{ext}"
_DEFAULT_MASK_FILENAME = "mask.png"
_EXTRA_CANONICAL_MASK_URL = "mask_url"


@dataclass(slots=True)
class ResolvedImage:
    """One reference image resolved into raw bytes + MIME for multipart upload."""

    mime_type: str
    data: bytes
    filename: str | None = None


def build_generation_body(
    *,
    request: ImageGenerationRequest,
    provider_model: str,
    target_url: str,
    canonical_size: str,
    resolved_quality: str | None,
) -> dict[str, Any]:
    """Translate the hub request into Azure's generations JSON body.

    :param request: hub-side ``ImageGenerationRequest`` after canonical
        size resolution.
    :param provider_model: vendor-side model identifier (Azure
        deployment name); only emitted into the body when ``target_url``
        does NOT already encode a deployment.
    :param target_url: fully-resolved Azure URL for the call (used to
        decide whether ``model`` is duplicated).
    :param canonical_size: ``WIDTHxHEIGHT`` after
        :func:`validate_image_size` canonicalization; passed verbatim.
    :param resolved_quality: hub-resolved upstream ``quality`` value
        produced by :func:`resolve_quality_for_upstream` (None ⇒ drop
        the field, see 模型YAML编写规范.md §5.3).
    """
    azure_extra = _azure_extra(request)
    body: dict[str, Any] = {
        FIELD_PROMPT: request.prompt,
        FIELD_N: request.n,
        FIELD_SIZE: canonical_size or request.size,
    }
    if resolved_quality is not None:
        body[FIELD_QUALITY] = resolved_quality
    output_format = _resolve_output_format(
        azure_extra, request.output_format, request.response_format
    )
    if output_format:
        body[FIELD_OUTPUT_FORMAT] = output_format

    if _should_include_model(target_url=target_url, provider_model=provider_model):
        body[FIELD_MODEL] = provider_model

    background = (
        request.background
        if request.background != "auto"
        else azure_extra.get(EXTRA_AZURE_BACKGROUND)
    )
    if isinstance(background, str) and background:
        body[FIELD_BACKGROUND] = background
    output_compression = azure_extra.get(EXTRA_AZURE_OUTPUT_COMPRESSION)
    if isinstance(output_compression, int):
        body[FIELD_OUTPUT_COMPRESSION] = output_compression
    return body


async def build_edit_multipart(
    *,
    request: ImageGenerationRequest,
    provider_model: str,
    target_url: str,
    canonical_size: str,
    resolved_quality: str | None,
    http_client: httpx.AsyncClient,
) -> tuple[dict[str, str], list[tuple[str, tuple[str, bytes, str]]]]:
    """Translate the hub request into Azure's edits multipart form.

    Edits require at least one reference image (``image_urls`` non-empty
    is enforced by the application service before this builder runs).
    URL-form references are fetched via ``http_client``; ``data:`` URIs
    are decoded locally. The mask, when supplied, comes from canonical
    ``extra.mask_url`` (URL or data URI), with ``extra.azure.mask_url``
    kept as a compatibility fallback.
    """
    azure_extra = _azure_extra(request)
    if not request.image_urls:
        raise ValidationException(
            "azure_openai image edit requires at least one reference image",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )

    data: dict[str, str] = {
        FIELD_PROMPT: request.prompt,
        FIELD_N: str(request.n),
        FIELD_SIZE: canonical_size or request.size,
    }
    if resolved_quality is not None:
        data[FIELD_QUALITY] = resolved_quality
    output_format = _resolve_output_format(
        azure_extra, request.output_format, request.response_format
    )
    if output_format:
        data[FIELD_OUTPUT_FORMAT] = output_format

    if _should_include_model(target_url=target_url, provider_model=provider_model):
        data[FIELD_MODEL] = provider_model

    background = (
        request.background
        if request.background != "auto"
        else azure_extra.get(EXTRA_AZURE_BACKGROUND)
    )
    if isinstance(background, str) and background:
        data[FIELD_BACKGROUND] = background
    output_compression = azure_extra.get(EXTRA_AZURE_OUTPUT_COMPRESSION)
    if isinstance(output_compression, int):
        data[FIELD_OUTPUT_COMPRESSION] = str(output_compression)
    input_fidelity = azure_extra.get(EXTRA_AZURE_INPUT_FIDELITY)
    if isinstance(input_fidelity, str) and input_fidelity:
        data[FIELD_INPUT_FIDELITY] = input_fidelity

    files: list[tuple[str, tuple[str, bytes, str]]] = []
    for index, source in enumerate(request.image_urls, start=1):
        resolved = await resolve_reference_image(source=source, http_client=http_client)
        files.append(
            (
                FIELD_IMAGE_ARRAY,
                (
                    resolved.filename
                    or _DEFAULT_REFERENCE_FILENAME_FORMAT.format(
                        index=index, ext=_extension_for_mime(resolved.mime_type)
                    ),
                    resolved.data,
                    resolved.mime_type,
                ),
            )
        )

    mask_url = _resolve_mask_url(request=request, azure_extra=azure_extra)
    if isinstance(mask_url, str) and mask_url:
        mask_resolved = await resolve_reference_image(source=mask_url, http_client=http_client)
        files.append(
            (
                FIELD_MASK,
                (
                    mask_resolved.filename or _DEFAULT_MASK_FILENAME,
                    mask_resolved.data,
                    mask_resolved.mime_type,
                ),
            )
        )

    return data, files


async def resolve_reference_image(
    *,
    source: str,
    http_client: httpx.AsyncClient,
) -> ResolvedImage:
    """Resolve a reference image URI / URL into raw bytes + MIME.

    :raises ValidationException: when the URI is malformed (bad data:
        URI / unsupported scheme).
    :raises ProviderException: when the upstream URL fetch fails or
        returns a non-2xx response (HTTP 502 path; treated as fetch
        failure rather than caller validation).
    """
    if not source or not isinstance(source, str):
        raise ValidationException(
            "image_urls entries must be non-empty strings",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    match = _DATA_URI_RE.match(source.strip())
    if match is not None:
        mime = match.group("mime") or _DEFAULT_MIME
        try:
            payload = base64.b64decode(match.group("payload"), validate=True)
        except (ValueError, TypeError) as exc:
            raise ValidationException(
                "image_urls data URI has malformed base64 payload",
                code=ErrorCodeEnum.VALIDATION_ERROR,
            ) from exc
        return ResolvedImage(mime_type=mime, data=payload)

    if not source.startswith(("http://", "https://")):
        raise ValidationException(
            f"image_urls entries must be http(s) URLs or data URIs; got {source[:32]!r}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    try:
        response = await http_client.get(source)
    except httpx.HTTPError as exc:
        raise ProviderException(
            message=f"failed to fetch reference image from {source!r}: {exc}",
            code=ErrorCodeEnum.REFERENCE_IMAGE_FETCH_FAILED,
        ) from exc
    if response.status_code >= 400:
        raise ProviderException(
            message=(f"reference image fetch returned HTTP {response.status_code} from {source!r}"),
            code=ErrorCodeEnum.REFERENCE_IMAGE_FETCH_FAILED,
        )
    mime = response.headers.get("content-type", _DEFAULT_MIME).split(";")[0].strip()
    return ResolvedImage(mime_type=mime or _DEFAULT_MIME, data=response.content)


def _azure_extra(request: ImageGenerationRequest) -> dict[str, Any]:
    extra = request.extra.get(EXTRA_AZURE_NAMESPACE)
    if isinstance(extra, dict):
        return extra
    return {}


def _resolve_mask_url(
    *,
    request: ImageGenerationRequest,
    azure_extra: dict[str, Any],
) -> Any:
    canonical = request.extra.get(_EXTRA_CANONICAL_MASK_URL)
    if canonical:
        return canonical
    return azure_extra.get(EXTRA_AZURE_MASK_URL)


def _resolve_output_format(
    azure_extra: dict[str, Any],
    output_format: str,
    response_format: str,
) -> str | None:
    """Pick an Azure ``output_format`` ('png' / 'jpeg' / 'webp') or ``None``.

    Source priority: ``extra.azure.output_format`` > inferred from
    ``response_format``; ``b64_json`` does not imply a format, so
    returning ``None`` lets Azure use its deployment default.
    """
    if output_format != "auto":
        return output_format
    explicit = azure_extra.get(EXTRA_AZURE_OUTPUT_FORMAT)
    if isinstance(explicit, str) and explicit:
        return explicit.lower()
    if response_format == DEFAULT_IMAGE_RESPONSE_FORMAT:
        return None
    if response_format == IMAGE_RESPONSE_FORMAT_B64_JSON:
        return None
    return None


def _should_include_model(*, target_url: str, provider_model: str) -> bool:
    if not provider_model or not target_url:
        return False
    return PATH_DEPLOYMENTS_SEGMENT not in target_url


def _extension_for_mime(mime_type: str) -> str:
    if mime_type == "image/jpeg":
        return ".jpg"
    if mime_type == "image/webp":
        return ".webp"
    return ".png"
