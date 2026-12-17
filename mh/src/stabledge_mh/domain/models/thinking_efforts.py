"""Domain model + parser for ``model_config.thinking_efforts``.

The JSONB ``thinking_efforts`` column is the single source of truth for
how an LLM model exposes its thinking effort tiers. Each option carries
an ``is_default`` flag marking the tier the runtime applies when the
caller does not select one. Every layer in the gateway reads the column
through this module:

* API request schemas use :func:`validate_thinking_efforts_payload`
  to reject ill-shaped writes (including more than one ``is_default``
  option) before they hit the repository.
* The repository write helper re-validates as defence in depth and
  stores the JSON verbatim.
* The repository read helper, application services, and provider
  runtime gating call :func:`parse_thinking_efforts` to turn the JSONB
  into typed :class:`ThinkingEffortOption` instances, and
  :func:`default_thinking_effort` to resolve the menu default.
* Provider builders project the request's selected option (or the
  default) through
  :func:`app.providers.llm.thinking_gating.apply_thinking_effort`.
  Migration 032 moved effort selection back to request time: the
  caller's ``reasoning_effort`` is an id selector into this menu.

Dependency direction
--------------------
This module imports only from :mod:`app.config.llm_thinking_constants`
and the stdlib. It MUST NOT import API, repository, or provider modules
so the LLM domain stays at the bottom of the dependency graph.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from stabledge_mh.config.llm_thinking_constants import (
    THINKING_EFFORTS_DISPLAY_NAME,
    THINKING_EFFORTS_ID,
    THINKING_EFFORTS_IS_DEFAULT,
    THINKING_EFFORTS_WIRE,
    THINKING_EFFORTS_WIRE_FIELD,
    THINKING_EFFORTS_WIRE_FIELD_ALLOWED,
    THINKING_EFFORTS_WIRE_FIELD_TO_TYPE,
    THINKING_EFFORTS_WIRE_TYPE,
    THINKING_EFFORTS_WIRE_TYPE_ALLOWED,
    THINKING_EFFORTS_WIRE_TYPE_STRING,
    THINKING_EFFORTS_WIRE_VALUE,
)


@dataclass(frozen=True, slots=True)
class ThinkingEffortWire:
    """Typed projection of a ``thinking_efforts[].wire`` object.

    Carries the JSON value in its original Python type (``str`` or
    ``int``) so provider builders that need integer math (Qwen
    ``thinking_budget``) never have to re-coerce from a string.
    """

    type: str
    field: str
    value: str | int


@dataclass(frozen=True, slots=True)
class ThinkingEffortOption:
    """One entry in ``model_config.thinking_efforts``.

    ``wire`` is ``None`` for the "no intensity injection" option used by
    models with only a thinking on/off surface (moonshot, zai, ark,
    minimax) or for an explicit opt-out from a multi-tier model.

    ``is_default`` marks the option the runtime applies when the caller
    omits ``reasoning_effort`` or sends an id absent from the menu. At
    most one option per menu carries it (migration 032 replaced the
    former per-row ``thinking_effort`` pin with this flag).
    """

    id: str
    display_name: str
    wire: ThinkingEffortWire | None
    is_default: bool = False


class ThinkingEffortsValidationError(ValueError):
    """Raised by :func:`validate_thinking_efforts_payload` for ill-shaped JSON.

    Inherits from ``ValueError`` so Pydantic ``field_validator`` paths
    surface the message under the normal 422 validation flow.
    """


def parse_thinking_efforts(value: Any) -> list[ThinkingEffortOption]:
    """Parse a persisted ``thinking_efforts`` JSONB value into options.

    The parser is intentionally lenient: a ``None``, malformed entry,
    or empty list returns ``[]`` so older rows (or memory fixtures
    that omit the column) keep working as "model has no thinking
    effort surface". The strict validator (used on write) lives in
    :func:`validate_thinking_efforts_payload`.
    """
    if not isinstance(value, list):
        return []
    options: list[ThinkingEffortOption] = []
    for raw in value:
        option = _parse_option(raw)
        if option is not None:
            options.append(option)
    return options


def validate_thinking_efforts_payload(
    value: Any,
) -> list[dict[str, Any]] | None:
    """Validate a ``thinking_efforts`` payload before persistence.

    Returns the input unchanged (apart from copying each entry into a
    fresh dict so the storage layer cannot mutate caller state). Raises
    :class:`ThinkingEffortsValidationError` whenever the structure
    departs from the contract documented in
    :mod:`app.config.llm_thinking_constants`.

    ``None`` is accepted and round-trips as ``None`` (column is
    nullable; the runtime treats it as "no effort surface").
    """
    if value is None:
        return None
    if not isinstance(value, list):
        raise ThinkingEffortsValidationError(
            "thinking_efforts must be a list of option objects or null"
        )
    seen_ids: set[str] = set()
    default_ids: list[str] = []
    normalised: list[dict[str, Any]] = []
    for index, raw in enumerate(value):
        entry = _validated_option(raw, index)
        option_id = entry[THINKING_EFFORTS_ID]
        if option_id in seen_ids:
            raise ThinkingEffortsValidationError(
                f"thinking_efforts[{index}].id={option_id!r} is duplicated"
            )
        seen_ids.add(option_id)
        if entry.get(THINKING_EFFORTS_IS_DEFAULT) is True:
            default_ids.append(option_id)
        normalised.append(entry)
    if len(default_ids) > 1:
        raise ThinkingEffortsValidationError(
            f"thinking_efforts may flag at most one option as is_default, got {default_ids!r}"
        )
    return normalised


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _parse_option(raw: Any) -> ThinkingEffortOption | None:
    if not isinstance(raw, dict):
        return None
    option_id = raw.get(THINKING_EFFORTS_ID)
    display_name = raw.get(THINKING_EFFORTS_DISPLAY_NAME)
    if not isinstance(option_id, str) or not option_id:
        return None
    display_name_str = str(display_name) if display_name is not None else ""
    is_default = raw.get(THINKING_EFFORTS_IS_DEFAULT) is True
    wire_raw = raw.get(THINKING_EFFORTS_WIRE)
    if wire_raw is None:
        return ThinkingEffortOption(
            id=option_id,
            display_name=display_name_str,
            wire=None,
            is_default=is_default,
        )
    wire = _parse_wire(wire_raw)
    if wire is None:
        return None
    return ThinkingEffortOption(
        id=option_id,
        display_name=display_name_str,
        wire=wire,
        is_default=is_default,
    )


def default_thinking_effort(
    options: list[ThinkingEffortOption],
) -> ThinkingEffortOption | None:
    """Return the menu's default option, or ``None`` for an empty menu.

    Resolution order:
      1. the option flagged ``is_default`` (canonical, set by migration
         032 / the admin write path);
      2. the first option, as a defensive fallback for legacy rows whose
         menu predates the ``is_default`` flag.
    """
    if not options:
        return None
    for option in options:
        if option.is_default:
            return option
    return options[0]


def _parse_wire(raw: Any) -> ThinkingEffortWire | None:
    if not isinstance(raw, dict):
        return None
    wire_type = raw.get(THINKING_EFFORTS_WIRE_TYPE)
    wire_field = raw.get(THINKING_EFFORTS_WIRE_FIELD)
    wire_value = raw.get(THINKING_EFFORTS_WIRE_VALUE)
    if not isinstance(wire_type, str) or wire_type not in THINKING_EFFORTS_WIRE_TYPE_ALLOWED:
        return None
    if not isinstance(wire_field, str) or wire_field not in THINKING_EFFORTS_WIRE_FIELD_ALLOWED:
        return None
    expected_type = THINKING_EFFORTS_WIRE_FIELD_TO_TYPE[wire_field]
    if wire_type != expected_type:
        return None
    if wire_type == THINKING_EFFORTS_WIRE_TYPE_STRING:
        if not isinstance(wire_value, str) or not wire_value:
            return None
        return ThinkingEffortWire(type=wire_type, field=wire_field, value=wire_value)
    # ``int`` branch — ``bool`` is a subclass of ``int`` in Python, so we
    # filter it explicitly to avoid letting ``True`` slip through as ``1``.
    if isinstance(wire_value, bool) or not isinstance(wire_value, int):
        return None
    return ThinkingEffortWire(type=wire_type, field=wire_field, value=wire_value)


def _validated_option(raw: Any, index: int) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ThinkingEffortsValidationError(f"thinking_efforts[{index}] must be an object")
    option_id = raw.get(THINKING_EFFORTS_ID)
    if not isinstance(option_id, str) or not option_id.strip():
        raise ThinkingEffortsValidationError(
            f"thinking_efforts[{index}].id is required and must be a non-empty string"
        )
    option_id = option_id.strip()
    display_name = raw.get(THINKING_EFFORTS_DISPLAY_NAME)
    if not isinstance(display_name, str) or not display_name.strip():
        raise ThinkingEffortsValidationError(
            f"thinking_efforts[{index}].display_name is required and must be a non-empty string"
        )
    display_name = display_name.strip()
    is_default = _validated_is_default(raw, index)
    if THINKING_EFFORTS_WIRE not in raw:
        raise ThinkingEffortsValidationError(
            f"thinking_efforts[{index}].wire is required (use null for no-effort options)"
        )
    wire_raw = raw[THINKING_EFFORTS_WIRE]
    if wire_raw is None:
        return {
            THINKING_EFFORTS_ID: option_id,
            THINKING_EFFORTS_DISPLAY_NAME: display_name,
            THINKING_EFFORTS_WIRE: None,
            THINKING_EFFORTS_IS_DEFAULT: is_default,
        }
    wire = _validated_wire(wire_raw, index)
    return {
        THINKING_EFFORTS_ID: option_id,
        THINKING_EFFORTS_DISPLAY_NAME: display_name,
        THINKING_EFFORTS_WIRE: wire,
        THINKING_EFFORTS_IS_DEFAULT: is_default,
    }


def _validated_is_default(raw: dict[str, Any], index: int) -> bool:
    """Coerce the optional ``is_default`` flag to a strict bool.

    Absent → ``False``. A present value must be a real boolean (``bool``
    is filtered from ``int`` callers) so an admin cannot smuggle a truthy
    string through the write path.
    """
    if THINKING_EFFORTS_IS_DEFAULT not in raw:
        return False
    flag = raw[THINKING_EFFORTS_IS_DEFAULT]
    if not isinstance(flag, bool):
        raise ThinkingEffortsValidationError(
            f"thinking_efforts[{index}].is_default must be a boolean"
        )
    return flag


def _validated_wire(raw: Any, index: int) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ThinkingEffortsValidationError(
            f"thinking_efforts[{index}].wire must be an object or null"
        )
    wire_type = raw.get(THINKING_EFFORTS_WIRE_TYPE)
    if not isinstance(wire_type, str) or wire_type not in THINKING_EFFORTS_WIRE_TYPE_ALLOWED:
        raise ThinkingEffortsValidationError(
            f"thinking_efforts[{index}].wire.type must be one of "
            f"{sorted(THINKING_EFFORTS_WIRE_TYPE_ALLOWED)}"
        )
    wire_field = raw.get(THINKING_EFFORTS_WIRE_FIELD)
    if not isinstance(wire_field, str) or wire_field not in THINKING_EFFORTS_WIRE_FIELD_ALLOWED:
        raise ThinkingEffortsValidationError(
            f"thinking_efforts[{index}].wire.field must be one of "
            f"{sorted(THINKING_EFFORTS_WIRE_FIELD_ALLOWED)}"
        )
    expected_type = THINKING_EFFORTS_WIRE_FIELD_TO_TYPE[wire_field]
    if wire_type != expected_type:
        raise ThinkingEffortsValidationError(
            f"thinking_efforts[{index}].wire.type={wire_type!r} does not match "
            f"the required type {expected_type!r} for field {wire_field!r}"
        )
    if THINKING_EFFORTS_WIRE_VALUE not in raw:
        raise ThinkingEffortsValidationError(f"thinking_efforts[{index}].wire.value is required")
    wire_value = raw[THINKING_EFFORTS_WIRE_VALUE]
    if wire_type == THINKING_EFFORTS_WIRE_TYPE_STRING:
        if not isinstance(wire_value, str) or not wire_value.strip():
            raise ThinkingEffortsValidationError(
                f"thinking_efforts[{index}].wire.value must be a non-empty string"
            )
        wire_value = wire_value.strip()
    else:
        if isinstance(wire_value, bool) or not isinstance(wire_value, int):
            raise ThinkingEffortsValidationError(
                f"thinking_efforts[{index}].wire.value must be an integer"
            )
    return {
        THINKING_EFFORTS_WIRE_TYPE: wire_type,
        THINKING_EFFORTS_WIRE_FIELD: wire_field,
        THINKING_EFFORTS_WIRE_VALUE: wire_value,
    }


__all__ = [
    "ThinkingEffortOption",
    "ThinkingEffortWire",
    "ThinkingEffortsValidationError",
    "default_thinking_effort",
    "parse_thinking_efforts",
    "validate_thinking_efforts_payload",
]
