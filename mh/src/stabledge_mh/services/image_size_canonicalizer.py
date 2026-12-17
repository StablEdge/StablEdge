"""Provider-neutral image size canonicalization.

Image YAML files advertise sizing through the locked ``size_constraints`` schema.
Two modes are supported:

* ``mode: "enum"`` + ``enum_sizes: list[str]`` -- only the listed sizes
  are accepted. No active provider YAML uses this mode after the
  gpt-image-1 retirement, but the branch is retained so future
  deployments with a fixed-size enumeration can opt in without code
  changes.
* ``mode: "free"`` with optional ``multiple`` / ``min_pixels`` /
  ``max_pixels`` / ``max_long_edge`` / ``max_aspect_ratio`` -- any
  ``WIDTHxHEIGHT`` that satisfies all present constraints.

Both modes may declare ``preset_sizes_by_tier`` to resolve hub-level
short codes such as ``"4K"`` / ``"3K"`` (paired with an ``aspect_ratio``)
into concrete ``WIDTHxHEIGHT`` strings. This module owns that resolution
plus the violation reporting, and is consumed by adapters that need
``WIDTHxHEIGHT`` on the wire (currently Azure OpenAI and a relay channel).

History
-------

Historically these rules lived in
``app/providers/image/azure_openai/image_size_validator.py``. They were
hoisted to the services layer when a relay channel was retrofitted with the same
canonicalization step; the original module is preserved as a thin
re-export shim to avoid breaking pre-existing imports.

API
---

* :func:`validate_image_size` -- canonical ``size`` resolution. Returns
  the resolved ``WIDTHxHEIGHT`` string and raises
  :class:`ValidationException` on violation. Tolerant of ``"auto"`` /
  empty input by consulting the YAML default; tolerant of ``None``
  ``size_constraints`` by returning the original size with light
  normalization.
* :func:`assert_canonical_size_or_empty` -- defense-in-depth guard for
  request builders that must never forward non-canonical sizes upstream.
  Raises :class:`ConfigurationException` so callers see a hub-internal
  contract violation rather than a misleading caller-input error.
"""

from __future__ import annotations

import re
from typing import Any

from stabledge_mh.config.constants import IMAGE_SIZE_CONSTRAINT_PRESET_SIZES_BY_TIER_KEY
from stabledge_mh.domain.enums.error_code_enum import ErrorCodeEnum
from stabledge_mh.domain.exceptions.configuration_exception import ConfigurationException
from stabledge_mh.domain.exceptions.validation_exception import ValidationException

# Canonical ``WIDTHxHEIGHT`` wire shape recognised by Azure and relay channels.
# 3-4 digits per axis accommodates current ``min_pixels`` / ``max_pixels``
# budgets (512x512 lower bound through 3840x2160 upper bound).
_CANONICAL_SIZE_RE = re.compile(r"^\d{3,4}x\d{3,4}$")

# Hub-level convenience: callers may send ``"auto"`` (or empty) to defer
# size selection to the YAML ``default_params.size`` value.
_AUTO_SIZE = "auto"

# Adapters inject ``default_params.size`` into the ``size_constraints``
# mapping under this key when handling ``size="auto"``; the canonicalizer
# strips it back out before re-validating the default.
_DEFAULT_SIZE_CONSTRAINT_KEY = "default_size"

# ``size_constraints.mode`` tokens. Documented in the YAML spec §5.
_MODE_KEY = "mode"
_MODE_ENUM = "enum"
_MODE_FREE = "free"

# ``size_constraints`` free-mode budget keys.
_KEY_ENUM_SIZES = "enum_sizes"
_KEY_MULTIPLE = "multiple"
_KEY_MIN_PIXELS = "min_pixels"
_KEY_MAX_PIXELS = "max_pixels"
_KEY_MAX_LONG_EDGE = "max_long_edge"
_KEY_MAX_ASPECT_RATIO = "max_aspect_ratio"

# Wire-shape token used by both the canonical wire format and the tier
# preset table values. Kept as a constant so callers and tests never
# have to repeat the literal character.
_SIZE_AXIS_SEPARATOR = "x"

# Tolerant pre-parse converts ``W:H`` / ``W*H`` to ``WxH`` before applying
# the canonical regex. The hub never sends these alternate separators
# itself but historical sandbox callers do.
_ALT_SEPARATORS: tuple[str, ...] = ("*", ":")

# Public message fragment used in violation messages so callers / docs
# can grep for one consistent phrasing of "the wire shape we expect".
_CANONICAL_SIZE_DESCRIPTION = "WIDTHxHEIGHT"


def validate_image_size(
    *,
    size: str,
    size_constraints: dict[str, Any] | None,
    aspect_ratio: str | None = None,
) -> str:
    """Canonicalize ``size`` against the model's ``size_constraints`` block.

    :param size: caller-supplied size string (already mapped from the
        request shape).
    :param size_constraints: loaded YAML ``size_constraints`` mapping;
        ``None`` means "unconstrained at the hub layer; let the upstream
        4xx if invalid".
    :param aspect_ratio: optional hub aspect ratio used to resolve a
        YAML ``preset_sizes_by_tier`` short code such as ``"3K"`` into
        the concrete ``WIDTHxHEIGHT`` shape upstream gateways expect.
    :return: canonicalized ``WIDTHxHEIGHT`` string (or normalized
        original on ``size_constraints is None``).
    :raises ValidationException: when ``size`` violates the constraint
        block; mapped to HTTP 400 by the global error handler.
    """
    cleaned_size = _normalize_size(size)
    if not cleaned_size or cleaned_size == _AUTO_SIZE:
        return _resolve_auto_size(size_constraints)
    if size_constraints is None:
        return cleaned_size

    mode = size_constraints.get(_MODE_KEY)
    if mode == _MODE_ENUM:
        return _validate_enum_mode(
            size=size,
            cleaned_size=cleaned_size,
            constraints=size_constraints,
        )
    if mode == _MODE_FREE:
        resolved_size = _resolve_preset_size(
            size=size,
            aspect_ratio=aspect_ratio,
            constraints=size_constraints,
        )
        return _validate_free_mode(
            size=resolved_size or size,
            constraints=size_constraints,
        )

    raise ValidationException(
        f"size_constraints.{_MODE_KEY}={mode!r} is not supported; "
        f"expected {_MODE_ENUM!r} or {_MODE_FREE!r}",
        code=ErrorCodeEnum.CONFIG_ERROR,
    )


def assert_canonical_size_or_empty(size: str, *, context: str) -> None:
    """Guard a request builder against forwarding a non-canonical ``size``.

    Adapters that must send ``WIDTHxHEIGHT`` upstream (Azure, relays)
    rely on the application-service or adapter layer to canonicalize
    short codes such as ``"4K"`` ahead of the wire serialiser. If the
    serialiser ever sees a non-canonical, non-empty ``size`` it is a
    hub-internal contract violation: the builder must surface that as
    :class:`ConfigurationException` (HTTP 500 ``CONFIG_ERROR``) so the
    failure is recognisably "our bug" rather than a misleading caller
    validation error or an opaque upstream 4xx.

    Empty / ``auto`` are explicitly allowed: those are valid hub inputs
    that the canonicalizer would have resolved earlier. The guard only
    rejects strings that look like leaked short codes or otherwise
    malformed dimensions.

    :param size: value the builder is about to write into the upstream
        request body / form.
    :param context: human-readable origin tag, e.g.
        ``"azure.build_generation_body"``. Surfaced verbatim in the
        exception message so the offending builder can be located from
        the log line alone.
    """
    if not size:
        return
    cleaned = _normalize_size(size)
    if not cleaned or cleaned == _AUTO_SIZE:
        return
    if _CANONICAL_SIZE_RE.match(cleaned):
        return
    raise ConfigurationException(
        f"{context}: non-canonical size {size!r} reached the wire serialiser; "
        f"expected {_CANONICAL_SIZE_DESCRIPTION} or empty. This is a hub-internal "
        "invariant violation -- see app/services/image_size_canonicalizer.py."
    )


def _normalize_size(value: str) -> str:
    """Tolerant pre-parse: collapse whitespace, accept ``*`` / ``:`` as ``x``."""
    cleaned = (value or "").strip().lower().replace(" ", "")
    for separator in _ALT_SEPARATORS:
        cleaned = cleaned.replace(separator, _SIZE_AXIS_SEPARATOR)
    return cleaned


def _parse_size(value: str) -> tuple[int, int]:
    """Parse a normalised ``WIDTHxHEIGHT`` string into ``(width, height)``."""
    cleaned = _normalize_size(value)
    if not _CANONICAL_SIZE_RE.match(cleaned):
        raise ValidationException(
            f"size {value!r} is not a {_CANONICAL_SIZE_DESCRIPTION} shape",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    width_s, height_s = cleaned.split(_SIZE_AXIS_SEPARATOR, 1)
    return int(width_s), int(height_s)


def _validate_enum_mode(
    *,
    size: str,
    cleaned_size: str,
    constraints: dict[str, Any],
) -> str:
    """Validate ``size`` against a closed ``enum_sizes`` list."""
    enum_sizes = constraints.get(_KEY_ENUM_SIZES) or []
    if not isinstance(enum_sizes, list) or not enum_sizes:
        raise ValidationException(
            f"size_constraints.{_MODE_KEY}={_MODE_ENUM!r} requires non-empty {_KEY_ENUM_SIZES}",
            code=ErrorCodeEnum.CONFIG_ERROR,
        )
    normalized_enum = [_normalize_size(item) for item in enum_sizes]
    if cleaned_size not in normalized_enum:
        raise ValidationException(
            f"size {size!r} is not allowed for this model; "
            f"allowed sizes: {sorted(normalized_enum)}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    return cleaned_size


def _resolve_preset_size(
    *,
    size: str,
    aspect_ratio: str | None,
    constraints: dict[str, Any],
) -> str:
    """Resolve a tier short code (for example ``3K``) to ``WIDTHxHEIGHT``.

    Upstream gateways accept ``WIDTHxHEIGHT``, while model YAML advertises
    human-friendly tier presets for the UI / agents. Only resolve when
    both the tier key and aspect ratio exist in the YAML table; otherwise
    let the normal free-mode validator produce the existing validation
    error for non-``WIDTHxHEIGHT`` values.
    """
    raw_table = constraints.get(IMAGE_SIZE_CONSTRAINT_PRESET_SIZES_BY_TIER_KEY)
    if not isinstance(raw_table, dict):
        return ""
    requested_tier = (size or "").strip()
    requested_aspect = (aspect_ratio or "").strip()
    if not requested_tier or not requested_aspect:
        return ""
    for tier_key, ratio_map in raw_table.items():
        if str(tier_key).strip().lower() != requested_tier.lower():
            continue
        if not isinstance(ratio_map, dict):
            return ""
        for ratio_key, preset_size in ratio_map.items():
            if str(ratio_key).strip() == requested_aspect and isinstance(preset_size, str):
                return preset_size.strip()
        return ""
    return ""


def _resolve_auto_size(size_constraints: dict[str, Any] | None) -> str:
    """Resolve canonical ``size=auto`` into the model's YAML default.

    ``size=auto`` is a hub-level convenience. Most upstream APIs still
    expect a concrete ``WIDTHxHEIGHT`` value, so the composition root
    injects the YAML ``default_params.size`` into the constraints
    mapping under :data:`_DEFAULT_SIZE_CONSTRAINT_KEY`. We validate that
    default against the normal constraints before returning it so a
    misconfigured YAML default surfaces as ``CONFIG_ERROR`` rather than
    leaking upstream.
    """
    if not size_constraints:
        return ""
    default_size = size_constraints.get(_DEFAULT_SIZE_CONSTRAINT_KEY)
    if not isinstance(default_size, str) or not default_size.strip():
        return ""
    constraints_without_default = {
        key: value for key, value in size_constraints.items() if key != _DEFAULT_SIZE_CONSTRAINT_KEY
    }
    return validate_image_size(
        size=default_size,
        size_constraints=constraints_without_default or None,
    )


def _validate_free_mode(*, size: str, constraints: dict[str, Any]) -> str:
    """Validate ``WIDTHxHEIGHT`` against the free-mode budget knobs."""
    width, height = _parse_size(size)
    _enforce_multiple(size=size, width=width, height=height, constraints=constraints)
    long_edge = max(width, height)
    _enforce_max_long_edge(size=size, long_edge=long_edge, constraints=constraints)
    _enforce_pixel_budget(size=size, width=width, height=height, constraints=constraints)
    _enforce_max_aspect_ratio(size=size, width=width, height=height, constraints=constraints)
    return f"{width}{_SIZE_AXIS_SEPARATOR}{height}"


def _enforce_multiple(*, size: str, width: int, height: int, constraints: dict[str, Any]) -> None:
    multiple = constraints.get(_KEY_MULTIPLE)
    if not isinstance(multiple, int) or multiple <= 0:
        return
    if width % multiple != 0 or height % multiple != 0:
        raise ValidationException(
            f"size {size!r} width and height must be multiples of {multiple}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )


def _enforce_max_long_edge(*, size: str, long_edge: int, constraints: dict[str, Any]) -> None:
    max_long_edge = constraints.get(_KEY_MAX_LONG_EDGE)
    if isinstance(max_long_edge, int) and long_edge > max_long_edge:
        raise ValidationException(
            f"size {size!r} long edge {long_edge} exceeds limit {max_long_edge}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )


def _enforce_pixel_budget(
    *, size: str, width: int, height: int, constraints: dict[str, Any]
) -> None:
    pixels = width * height
    min_pixels = constraints.get(_KEY_MIN_PIXELS)
    max_pixels = constraints.get(_KEY_MAX_PIXELS)
    if isinstance(min_pixels, int) and pixels < min_pixels:
        raise ValidationException(
            f"size {size!r} pixel count {pixels} is below minimum {min_pixels}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )
    if isinstance(max_pixels, int) and pixels > max_pixels:
        raise ValidationException(
            f"size {size!r} pixel count {pixels} exceeds maximum {max_pixels}",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )


def _enforce_max_aspect_ratio(
    *, size: str, width: int, height: int, constraints: dict[str, Any]
) -> None:
    max_aspect_ratio = constraints.get(_KEY_MAX_ASPECT_RATIO)
    if not isinstance(max_aspect_ratio, (int, float)):
        return
    long_edge = max(width, height)
    short_edge = min(width, height)
    if short_edge <= 0:
        return
    ratio = long_edge / short_edge
    if ratio > float(max_aspect_ratio):
        raise ValidationException(
            f"size {size!r} aspect ratio {ratio:.2f}:1 exceeds limit "
            f"{float(max_aspect_ratio):.2f}:1",
            code=ErrorCodeEnum.VALIDATION_ERROR,
        )


__all__ = [
    "assert_canonical_size_or_empty",
    "validate_image_size",
]
