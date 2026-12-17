"""Mode resolution and validation for image generation / edit calls.

The image domain exposes a unified ``mode`` field across providers.
The set of legal values is driven by the model's YAML / SQL
``constraints.mode_values`` plus the ``mode_required`` flag; this
module is the single source of truth for resolving and validating the
effective mode handed to provider adapters.

Extracted out of ``image_generation_service.py`` in P1-3 so the main
service file is left with the orchestration loop and the mode policy
stays unit-testable in isolation.

``constraints.mode_values`` YAML formats (both accepted):

* **String list** — legacy form, value-only::

    mode_values:
      - none

* **Tagged dict list** — adds a display label for UI dropdowns::

    mode_values:
      - text_to_image: "文生单图"
      - text_to_images: "文生多图"

Only the key/value (the mode identifier) participates in validation
and is forwarded to upstream POST bodies. The display label is
optional capability metadata surfaced through the API response so
clients can render localised dropdowns without re-reading YAML.
"""

from __future__ import annotations

from typing import Any

from stabledge_mh.application.commands.image_generation_create_command import (
    ImageGenerationCreateCommand,
)
from stabledge_mh.config.constants import (
    DEFAULT_IMAGE_MODE,
    IMAGE_CONSTRAINT_MODE_REQUIRED_KEY,
    IMAGE_CONSTRAINT_MODE_VALUES_KEY,
)
from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.domain.models.image_model_config import ImageModelConfig
from stabledge_mh.providers.image.mode_resolver import resolve_effective_command_mode


def parse_mode_value_entry(entry: Any) -> tuple[str | None, str | None]:
    """Normalise one ``mode_values`` YAML entry into ``(value, label)``.

    Accepts either of the two documented forms:

    * ``str`` → ``(entry, None)``. The legacy single-token form used
      by providers without a localised label (Azure / Vertex
      currently advertise ``mode_values: [none]``).
    * single-key ``dict`` → ``(key, label)`` where ``label`` is the
      dict value when it is a non-empty string, else ``None``. Used by
      Volcengine to attach Chinese display text like
      ``{text_to_image: "文生单图"}``.

    Returns ``(None, None)`` for malformed entries (empty strings,
    multi-key dicts, non-string keys) so callers can safely skip them
    without raising.
    """
    if isinstance(entry, str):
        return (entry, None) if entry else (None, None)
    if isinstance(entry, dict) and len(entry) == 1:
        key, label = next(iter(entry.items()))
        if not isinstance(key, str) or not key:
            return (None, None)
        if isinstance(label, str) and label:
            return key, label
        return key, None
    return (None, None)


def resolve_model_mode_capability(
    model: ImageModelConfig,
) -> tuple[tuple[str, ...], bool]:
    """Return ``(allowed_modes, mode_required)`` declared by a model.

    Mode discoverability is YAML/SQL-driven: ``constraints.mode_values``
    lists every mode the provider/model accepts for the unified
    ``mode`` request field, and ``constraints.mode_required=true``
    forces callers to send a concrete (non-``none``) value. Missing /
    malformed metadata defaults to ``(["none"], False)`` so adapters
    that have no special modes keep their historical behaviour.

    Both YAML shapes documented in the module docstring are accepted;
    only the mode identifier (the dict key) participates in the
    whitelist used by :func:`validate_request_mode` and forwarded to
    the upstream POST body.
    """
    constraints = model.constraints or {}
    raw_values = constraints.get(IMAGE_CONSTRAINT_MODE_VALUES_KEY)
    allowed: list[str] = []
    if isinstance(raw_values, list):
        for entry in raw_values:
            value, _label = parse_mode_value_entry(entry)
            if value is not None and value not in allowed:
                allowed.append(value)
    if not allowed:
        allowed = [DEFAULT_IMAGE_MODE]
    required = bool(constraints.get(IMAGE_CONSTRAINT_MODE_REQUIRED_KEY))
    return tuple(allowed), required


def resolve_effective_mode(
    *,
    command: ImageGenerationCreateCommand,
    model: ImageModelConfig,
) -> str:
    """Compute the effective ``mode`` for a command + resolved model.

    Thin wrapper over
    :func:`app.providers.image.mode_resolver.resolve_effective_command_mode`
    that keeps the service free of any direct dependency on
    provider-specific request builders: dispatching by provider, the
    canonical strip/trim of the top-level value and the per-provider
    ``extra.<provider>.mode`` compat shim all live in the resolver
    facade. The result is written verbatim into the downstream domain
    request so the adapter/builder layer reads ``request.mode`` as the
    single source of truth.
    """
    return resolve_effective_command_mode(
        provider=model.provider,
        top_level_mode=command.mode,
        extra=command.extra,
    )


def validate_request_mode(*, model: ImageModelConfig, mode: str) -> None:
    """Enforce the unified ``mode`` contract before the adapter runs.

    * ``mode_required=true`` (Volcengine Seedream) rejects ``none``.
    * Every model rejects values absent from its declared
      ``mode_values`` list so non-Volcengine providers cannot silently
      ignore mistyped mode values.

    Callers that omit ``mode`` see the schema/command default
    ``"none"``, which always passes for non-``mode_required`` models
    and always fails for ``mode_required`` models with a clear
    "select a mode" error.
    """
    allowed, required = resolve_model_mode_capability(model)
    if mode == DEFAULT_IMAGE_MODE and required:
        raise ValidationException(
            message=(
                f"model {model.model_id!r} requires an explicit "
                f"'mode'; allowed values: {sorted(allowed)}"
            ),
        )
    if mode not in allowed:
        raise ValidationException(
            message=(
                f"model {model.model_id!r} does not support mode "
                f"{mode!r}; allowed values: {sorted(allowed)}"
            ),
        )


__all__ = [
    "parse_mode_value_entry",
    "resolve_effective_mode",
    "resolve_model_mode_capability",
    "validate_request_mode",
]
