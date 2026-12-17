"""Hub → Volcengine Ark request builder.

Volcengine ``POST /api/v3/images/generations`` covers six image
generation/edit flows. Mode dispatch is driven by the unified
``ImageGenerationRequest.mode`` field; the builder no longer infers
intent from ``image_urls`` count or ``n``.

Mode-resolution boundary (single source of truth):

* :func:`resolve_volcengine_effective_mode` normalises the top-level
  ``mode`` and the ``extra.volcengine.mode`` compatibility entry into
  one effective string. The application service calls it before
  ``_validate_request_mode`` so the public HTTP contract honours the
  compat entry end-to-end (issue uncovered by the volcengine-mode
  mapping review). Once the service writes the resolved value back
  into the domain request, this module trusts ``request.mode``
  verbatim and never re-reads ``extra.volcengine.mode``.

Supported modes (mirrored in
``app/providers/image/volcengine/models/*.yaml``
``constraints.mode_values``):

* ``text_to_image`` — text-to-single-image. Body: no ``image``,
  ``sequential_image_generation="disabled"``.
* ``text_to_images`` — text-to-group. Body: no ``image``,
  ``sequential_image_generation="auto"``,
  ``sequential_image_generation_options.max_images=n``.
* ``image_to_image`` — single reference, single output. Body:
  ``image="<url|data-uri>"`` (scalar),
  ``sequential_image_generation="disabled"``.
* ``images_to_image`` — multi-image fusion, single output. Body:
  ``image=[...]``, ``sequential_image_generation="disabled"``.
* ``image_to_images`` — single reference, group output. Body:
  ``image="<url|data-uri>"``, ``sequential_image_generation="auto"``,
  ``max_images=n``.
* ``images_to_images`` — multi reference, group output. Body:
  ``image=[...]``, ``sequential_image_generation="auto"``,
  ``max_images=n``.

The builder validates the combination of mode, ``image_urls`` length
and ``n`` against this table. Invalid combinations raise
:class:`ValidationException` so the application service can return
``VALIDATION_ERROR`` instead of letting the upstream accept the call
and silently produce 1 image.

Volcengine requires an explicit mode: ``mode="none"`` and unsupported
mode values are rejected. The companion :func:`volcengine_extra`
helper still reads ``extra.volcengine.*`` for orthogonal knobs
(``watermark`` / ``output_format`` / ``optimize_prompt_mode``) but no
longer reads ``max_images`` / ``sequential_image_generation`` /
``disable_sequential`` — those are derived from ``mode`` and ``n``.

Reference: https://www.volcengine.com/docs/82379/1541523
"""

from __future__ import annotations

from http import HTTPStatus
from typing import Any

from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_MODE,
    DEFAULT_IMAGE_RESPONSE_FORMAT,
    IMAGE_RESPONSE_FORMAT_B64_JSON,
    IMAGE_RESPONSE_FORMAT_URL,
)
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_generation_request import ImageGenerationRequest
from stabledge_mh.providers.image.volcengine.model_profile import (
    VolcengineModelProfile,
    resolve_volcengine_model_profile,
)
from stabledge_mh.providers.image.volcengine.volcengine_constants import (
    EXTRA_VOLCENGINE_MODE,
    EXTRA_VOLCENGINE_NAMESPACE,
    EXTRA_VOLCENGINE_OPTIMIZE_PROMPT_MODE,
    EXTRA_VOLCENGINE_OUTPUT_FORMAT,
    EXTRA_VOLCENGINE_WATERMARK,
    FIELD_IMAGE,
    FIELD_MAX_IMAGES,
    FIELD_MODEL,
    FIELD_OPTIMIZE_PROMPT_MODE,
    FIELD_OPTIMIZE_PROMPT_OPTIONS,
    FIELD_OUTPUT_FORMAT,
    FIELD_PROMPT,
    FIELD_RESPONSE_FORMAT,
    FIELD_SEQUENTIAL_IMAGE_GENERATION,
    FIELD_SEQUENTIAL_IMAGE_GENERATION_OPTIONS,
    FIELD_SIZE,
    FIELD_WATERMARK,
    MODE_IMAGE_TO_IMAGE,
    MODE_IMAGE_TO_IMAGES,
    MODE_IMAGES_TO_IMAGE,
    MODE_IMAGES_TO_IMAGES,
    MODE_TEXT_TO_IMAGE,
    MODE_TEXT_TO_IMAGES,
    SEQUENTIAL_AUTO,
    SEQUENTIAL_DISABLED,
    VOLCENGINE_ALL_MODES,
    VOLCENGINE_MODES_EDIT,
    VOLCENGINE_MODES_GENERATION,
    VOLCENGINE_MODES_GROUP_OUTPUT,
    VOLCENGINE_MODES_MULTI_REFERENCE,
    VOLCENGINE_MODES_SINGLE_OUTPUT,
    VOLCENGINE_MODES_SINGLE_REFERENCE,
)

_AUTO_SIZE = "auto"
_DEFAULT_SIZE_KEY = "size"
_MAX_IMAGES_HARD_LIMIT = 15


def build_generation_body(
    *,
    request: ImageGenerationRequest,
    provider_model: str,
    default_params: dict[str, Any] | None,
) -> dict[str, Any]:
    """Translate the hub request into the Volcengine JSON body.

    The returned body is ready for ``POST /api/v3/images/generations``.
    Mode validation happens before any field is emitted so callers
    receive a clear ``VALIDATION_ERROR`` instead of a silently
    degraded upstream call.

    The application service is expected to have already normalised
    ``request.mode`` via :func:`resolve_volcengine_effective_mode`
    (i.e. ``extra.volcengine.mode`` was folded into the top-level
    ``mode`` upstream). The builder therefore reads ``request.mode``
    verbatim and does not re-consult the extra namespace for mode
    selection.

    :param request: hub-side ``ImageGenerationRequest`` after
        normalization.
    :param provider_model: vendor-side model ID (Seedream 4.5 / 5.0
        lite).
    :param default_params: per-model YAML defaults (``size``,
        ``watermark``, ``output_format``, ``response_format``);
        ``None`` skips defaulting.
    :raises ValidationException: when ``mode`` is missing, unknown,
        or incompatible with ``image_urls`` / ``n``.
    """
    extras = volcengine_extra(request)
    mode = (request.mode or "").strip() or DEFAULT_IMAGE_MODE
    profile = resolve_volcengine_model_profile(provider_model)
    _validate_mode_inputs(
        mode=mode,
        image_urls=request.image_urls,
        n=request.n,
        profile=profile,
    )

    body: dict[str, Any] = {
        FIELD_MODEL: provider_model,
        FIELD_PROMPT: request.prompt,
    }

    image_field = _resolve_image_field_for_mode(mode=mode, image_urls=request.image_urls)
    if image_field is not None:
        body[FIELD_IMAGE] = image_field

    size = _resolve_size(request=request, default_params=default_params)
    if size:
        body[FIELD_SIZE] = size

    response_format = _resolve_response_format(request=request, default_params=default_params)
    if response_format:
        body[FIELD_RESPONSE_FORMAT] = response_format

    output_format = _resolve_output_format(extras=extras, default_params=default_params)
    if output_format:
        body[FIELD_OUTPUT_FORMAT] = output_format

    watermark = _resolve_watermark(extras=extras, default_params=default_params)
    if watermark is not None:
        body[FIELD_WATERMARK] = watermark

    if profile.supports_sequential:
        sequential, max_images = _resolve_sequential_pair_for_mode(mode=mode, n=request.n)
        body[FIELD_SEQUENTIAL_IMAGE_GENERATION] = sequential
        if sequential == SEQUENTIAL_AUTO and max_images:
            body[FIELD_SEQUENTIAL_IMAGE_GENERATION_OPTIONS] = {
                FIELD_MAX_IMAGES: max_images,
            }

    optimize_mode = _resolve_optimize_prompt_mode(extras=extras, default_params=default_params)
    if optimize_mode:
        body[FIELD_OPTIMIZE_PROMPT_OPTIONS] = {
            FIELD_OPTIMIZE_PROMPT_MODE: optimize_mode,
        }

    return body


def volcengine_extra(request: ImageGenerationRequest) -> dict[str, Any]:
    """Return the ``extra.volcengine.*`` namespace as a dict (empty when absent)."""
    extra = request.extra.get(EXTRA_VOLCENGINE_NAMESPACE)
    return extra if isinstance(extra, dict) else {}


def resolve_volcengine_effective_mode(
    *,
    top_level_mode: str | None,
    extra: dict[str, Any] | None,
) -> str:
    """Compute the effective Volcengine ``mode`` for a request.

    Top-level ``mode`` is the single source of truth.
    ``extra.volcengine.mode`` is honoured only when the top-level
    field is the default sentinel ``"none"`` (or empty/whitespace).
    This keeps the older smoke-test contract working — new callers
    should always use the top-level field.

    The function is intentionally stateless and free of
    ``ImageGenerationRequest`` so the application service can call it
    while building the ``ImageGenerationCreateCommand`` → domain
    request transition, before the Volcengine adapter runs. This is
    the single normalisation point: downstream code (builder,
    adapter) reads ``request.mode`` verbatim.

    :param top_level_mode: the unified ``mode`` value carried by
        ``ImageGenerationCreateCommand`` / API schema.
    :param extra: the request's ``extra`` mapping; the
        ``volcengine.mode`` compat shim is read from
        ``extra["volcengine"]["mode"]`` when present.
    :return: a non-empty mode string. Falls back to
        :data:`DEFAULT_IMAGE_MODE` only when no source provides one
        so the downstream validator can still raise the canonical
        "explicit mode required" error.
    """
    candidate = (top_level_mode or "").strip()
    if candidate and candidate != DEFAULT_IMAGE_MODE:
        return candidate
    namespace = (extra or {}).get(EXTRA_VOLCENGINE_NAMESPACE)
    if isinstance(namespace, dict):
        extra_mode = namespace.get(EXTRA_VOLCENGINE_MODE)
        if isinstance(extra_mode, str) and extra_mode.strip():
            return extra_mode.strip()
    return candidate or DEFAULT_IMAGE_MODE


def _validate_mode_inputs(
    *,
    mode: str,
    image_urls: list[str],
    n: int,
    profile: VolcengineModelProfile | None = None,
) -> None:
    """Reject incoherent ``(mode, image_urls, n)`` combinations.

    Errors are raised as :class:`ValidationException` so the
    application service maps them to ``VALIDATION_ERROR`` with the
    builder's message intact. Volcengine requires a specific mode;
    ``mode="none"`` is rejected here in addition to the application
    service's generic ``mode_required`` enforcement so direct builder
    unit tests cover the same boundary.
    """
    profile = profile or resolve_volcengine_model_profile("")
    if mode == DEFAULT_IMAGE_MODE:
        raise ValidationException(
            message=(
                "volcengine requires an explicit 'mode'; supported "
                f"values: {list(VOLCENGINE_ALL_MODES)}"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
        )
    if mode not in VOLCENGINE_ALL_MODES:
        raise ValidationException(
            message=(
                f"volcengine does not support mode {mode!r}; supported "
                f"values: {list(VOLCENGINE_ALL_MODES)}"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
        )
    if mode not in profile.allowed_modes:
        raise ValidationException(
            message=(
                f"volcengine model does not support mode {mode!r}; supported values: "
                f"{list(profile.allowed_modes)}"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
        )

    refs = [s for s in image_urls if isinstance(s, str) and s.strip()]
    if len(refs) > profile.max_reference_images:
        raise ValidationException(
            message=(
                f"volcengine model accepts at most {profile.max_reference_images} "
                f"image_urls entries; received {len(refs)}"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
        )
    if mode in VOLCENGINE_MODES_GENERATION:
        if refs:
            raise ValidationException(
                message=(
                    f"volcengine mode {mode!r} is a text-to-image flow; "
                    "send /v1/image/generations without 'image_urls'"
                ),
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=HTTPStatus.BAD_REQUEST,
            )
    elif mode in VOLCENGINE_MODES_EDIT:
        if not refs:
            raise ValidationException(
                message=(
                    f"volcengine mode {mode!r} is an edit flow; "
                    "send /v1/image/edits with at least one image_urls entry"
                ),
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=HTTPStatus.BAD_REQUEST,
            )
        if mode in VOLCENGINE_MODES_SINGLE_REFERENCE and len(refs) != 1:
            raise ValidationException(
                message=(
                    f"volcengine mode {mode!r} requires exactly 1 "
                    f"image_urls entry; received {len(refs)}"
                ),
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=HTTPStatus.BAD_REQUEST,
            )
        if mode in VOLCENGINE_MODES_MULTI_REFERENCE and len(refs) < 2:
            raise ValidationException(
                message=(
                    f"volcengine mode {mode!r} requires at least 2 "
                    f"image_urls entries; received {len(refs)}"
                ),
                code=ErrorCodeEnum.VALIDATION_ERROR,
                status_code=HTTPStatus.BAD_REQUEST,
            )

    requested_n = max(1, int(n or 1))
    if requested_n > profile.max_n:
        raise ValidationException(
            message=(
                f"volcengine model requires n=1; received {requested_n}"
                if profile.max_n == 1
                else f"volcengine model accepts n up to {profile.max_n}; received {requested_n}"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
        )
    if mode in VOLCENGINE_MODES_SINGLE_OUTPUT and requested_n != 1:
        raise ValidationException(
            message=(
                f"volcengine mode {mode!r} is a single-output flow and "
                f"requires n=1; use {_companion_group_mode(mode)!r} for "
                "group output"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
        )
    if mode in VOLCENGINE_MODES_GROUP_OUTPUT and requested_n < 2:
        raise ValidationException(
            message=(
                f"volcengine mode {mode!r} is a group-output flow and "
                f"requires n>=2; use {_companion_single_mode(mode)!r} "
                "for single output"
            ),
            code=ErrorCodeEnum.VALIDATION_ERROR,
            status_code=HTTPStatus.BAD_REQUEST,
        )


def _companion_group_mode(mode: str) -> str:
    """Return the group-output companion for a single-output mode."""
    if mode == MODE_TEXT_TO_IMAGE:
        return MODE_TEXT_TO_IMAGES
    if mode == MODE_IMAGE_TO_IMAGE:
        return MODE_IMAGE_TO_IMAGES
    if mode == MODE_IMAGES_TO_IMAGE:
        return MODE_IMAGES_TO_IMAGES
    return mode


def _companion_single_mode(mode: str) -> str:
    """Return the single-output companion for a group-output mode."""
    if mode == MODE_TEXT_TO_IMAGES:
        return MODE_TEXT_TO_IMAGE
    if mode == MODE_IMAGE_TO_IMAGES:
        return MODE_IMAGE_TO_IMAGE
    if mode == MODE_IMAGES_TO_IMAGES:
        return MODE_IMAGES_TO_IMAGE
    return mode


def _resolve_image_field_for_mode(
    *,
    mode: str,
    image_urls: list[str],
) -> str | list[str] | None:
    """Return the ``image`` field value Volcengine expects for ``mode``.

    The validator already ensured the reference count matches the
    mode, so this helper only needs to project the cleaned list into
    Volcengine's scalar / array shape.
    """
    if mode in VOLCENGINE_MODES_GENERATION:
        return None
    cleaned = [s.strip() for s in image_urls if isinstance(s, str) and s.strip()]
    if mode in VOLCENGINE_MODES_SINGLE_REFERENCE:
        return cleaned[0]
    return cleaned


def _resolve_sequential_pair_for_mode(
    *,
    mode: str,
    n: int,
) -> tuple[str, int]:
    """Decide ``sequential_image_generation`` + ``max_images`` from mode + n.

    Single-output modes always emit ``disabled``; group-output modes
    emit ``auto`` with ``max_images=n``. ``n`` is clamped to the
    upstream hard limit (15) as a defence-in-depth even though the
    schema already caps it at 10 and the application service charges
    ``weight=command.n`` for the rate limiter.
    """
    if mode in VOLCENGINE_MODES_GROUP_OUTPUT:
        return SEQUENTIAL_AUTO, _clamp_max_images(int(n or 1))
    return SEQUENTIAL_DISABLED, 0


def _resolve_size(
    *,
    request: ImageGenerationRequest,
    default_params: dict[str, Any] | None,
) -> str:
    raw = (request.size or "").strip()
    if raw and raw.lower() != _AUTO_SIZE:
        return raw
    if default_params:
        candidate = default_params.get(_DEFAULT_SIZE_KEY)
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return ""


def _resolve_response_format(
    *,
    request: ImageGenerationRequest,
    default_params: dict[str, Any] | None,
) -> str:
    requested = (request.response_format or "").strip().lower()
    if requested in {IMAGE_RESPONSE_FORMAT_URL, IMAGE_RESPONSE_FORMAT_B64_JSON}:
        return requested
    if default_params:
        candidate = default_params.get(FIELD_RESPONSE_FORMAT)
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip().lower()
    return DEFAULT_IMAGE_RESPONSE_FORMAT


def _resolve_output_format(
    *,
    extras: dict[str, Any],
    default_params: dict[str, Any] | None,
) -> str | None:
    """Resolve ``output_format`` (only honoured by 5.0 lite).

    Source priority: ``extra.volcengine.output_format`` > YAML
    ``default_params.output_format`` > ``None`` (let upstream default).
    """
    explicit = extras.get(EXTRA_VOLCENGINE_OUTPUT_FORMAT)
    if isinstance(explicit, str) and explicit:
        return explicit.lower()
    if default_params:
        candidate = default_params.get(FIELD_OUTPUT_FORMAT)
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip().lower()
    return None


def _resolve_watermark(
    *,
    extras: dict[str, Any],
    default_params: dict[str, Any] | None,
) -> bool | None:
    """Resolve the ``watermark`` boolean.

    Source priority: ``extra.volcengine.watermark`` > YAML default.
    Returns ``None`` when neither side specifies a value so callers can
    rely on the upstream default (``true`` per Volcengine docs).
    """
    explicit = extras.get(EXTRA_VOLCENGINE_WATERMARK)
    if isinstance(explicit, bool):
        return explicit
    if default_params:
        candidate = default_params.get(FIELD_WATERMARK)
        if isinstance(candidate, bool):
            return candidate
    return None


def _clamp_max_images(value: int) -> int:
    if value < 1:
        return 1
    if value > _MAX_IMAGES_HARD_LIMIT:
        return _MAX_IMAGES_HARD_LIMIT
    return value


def _resolve_optimize_prompt_mode(
    *,
    extras: dict[str, Any],
    default_params: dict[str, Any] | None,
) -> str | None:
    explicit = extras.get(EXTRA_VOLCENGINE_OPTIMIZE_PROMPT_MODE)
    if isinstance(explicit, str) and explicit:
        return explicit.strip().lower()
    if default_params:
        candidate = default_params.get("optimize_prompt_mode")
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip().lower()
    return None
