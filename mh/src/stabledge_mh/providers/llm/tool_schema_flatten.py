"""Provider-neutral flattening of root ``oneOf``/``anyOf``/``allOf`` tool schemas.

Client tool schemas (for example the desktop ``terminal`` / ``conversation``
tools) often describe one action per root combinator branch and leave the
root ``properties`` empty. Upstreams that read only the root ``properties``
then see a tool without fields and emit ``{}`` arguments.

This module merges the branches into one root object schema. Two entry points
share the same merge rules:

* :func:`flatten_root_combinator_schema` with :data:`STRICT_FLATTEN_POLICY`
  (Anthropic): unmergeable schemas raise :class:`ToolSchemaFlattenError`, which
  the caller maps to a 400 validation error.
* :func:`flatten_tool_parameters_for_chat` (Chat Completions compatible
  providers): unmergeable schemas are returned unchanged with their root
  combinator, and a single warning is logged with the tool name and reason.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from enum import Enum
from typing import Any

from stabledge_mh.infra.logging.logger import get_logger

logger = get_logger("model_hub.tool_schema_flatten")

ROOT_COMBINATORS: tuple[str, ...] = ("oneOf", "anyOf", "allOf")

_ALL_OF = "allOf"
_PROPERTY_UNION_COMBINATOR = "anyOf"
_NULLABLE_COMBINATORS: tuple[str, ...] = ("anyOf", "oneOf")
_NULL_TYPE = "null"
_OBJECT_TYPE = "object"
_STRING_TYPE = "string"
_BOOLEAN_TYPE = "boolean"
_INTEGER_TYPE = "integer"
_NUMBER_TYPE = "number"
_ACTION_FIELD = "action"
_DISCRIMINATOR_KEY = "discriminator"
_DEFS_KEY = "$defs"
_DEFS_REF_PREFIX = "#/$defs/"
_REF_KEY = "$ref"
_ADDITIONAL_PROPERTIES_KEY = "additionalProperties"
_UNKNOWN_TOOL_NAME = "<unknown>"

_ANNOTATION_KEYS: frozenset[str] = frozenset({"title", "description", "default", "examples"})
_LITERAL_KEYS: frozenset[str] = frozenset({"const", "enum"})
_TYPE_DEFINING_KEYS: frozenset[str] = frozenset({"type", "anyOf", "oneOf", "allOf", "$ref"})
_LOWER_BOUND_KEYS: frozenset[str] = frozenset(
    {"minimum", "exclusiveMinimum", "minLength", "minItems"}
)
_UPPER_BOUND_KEYS: frozenset[str] = frozenset(
    {"maximum", "exclusiveMaximum", "maxLength", "maxItems"}
)
_ROOT_KEYS_REBUILT: frozenset[str] = frozenset(
    {*ROOT_COMBINATORS, _DISCRIMINATOR_KEY, _DEFS_KEY, "properties", "required"}
)


class ToolSchemaFlattenError(ValueError):
    """A root combinator schema cannot be merged into one object schema."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class AdditionalPropertiesMode(str, Enum):
    """How the flattened root ``additionalProperties`` is produced."""

    # Always write a boolean (defaults to ``False``); historical Anthropic behavior.
    FORCE_BOOLEAN = "force_boolean"
    # Keep the original root value only when the source schema declares it.
    PRESERVE_IF_PRESENT = "preserve_if_present"


@dataclass(frozen=True)
class FlattenPolicy:
    """Caller-specific knobs; merge rules are identical for every policy."""

    additional_properties: AdditionalPropertiesMode
    # Add a JSON ``type`` to untyped ``const``/``enum`` root properties of the
    # flattened schema. Some Chat upstreams (e.g. moonshot) reject properties
    # without ``type`` once the literals are no longer hidden in a combinator.
    infer_literal_types: bool = False


STRICT_FLATTEN_POLICY = FlattenPolicy(
    additional_properties=AdditionalPropertiesMode.FORCE_BOOLEAN,
    infer_literal_types=False,
)
LENIENT_FLATTEN_POLICY = FlattenPolicy(
    additional_properties=AdditionalPropertiesMode.PRESERVE_IF_PRESENT,
    infer_literal_types=True,
)


@dataclass(frozen=True)
class _NullableShape:
    """A property schema split into nullability and its canonical base shape."""

    nullable: bool
    base: dict[str, Any]


def root_combinators(schema: dict[str, Any]) -> tuple[str, ...]:
    """Return the root combinator keys present in ``schema`` (in canonical order)."""
    return tuple(key for key in ROOT_COMBINATORS if key in schema)


def flatten_root_combinator_schema(
    schema: dict[str, Any],
    *,
    policy: FlattenPolicy,
) -> dict[str, Any]:
    """Return a deep copy of ``schema`` with its root combinator merged away.

    Schemas without a root combinator are returned as a deep copy unchanged.

    :raises ToolSchemaFlattenError: when the schema cannot be merged.
    """
    present = root_combinators(schema)
    if len(present) > 1:
        raise ToolSchemaFlattenError(
            f"multiple root combinators are unsupported: {', '.join(present)}"
        )
    if not present:
        return deepcopy(schema)
    return _flatten_root_combinator(schema, combinator=present[0], policy=policy)


def flatten_tool_parameters_for_chat(
    schema: dict[str, Any],
    *,
    tool_name: str = _UNKNOWN_TOOL_NAME,
) -> dict[str, Any]:
    """Best-effort flattening of a tool schema for Chat Completions ``parameters``.

    * no root ``oneOf``/``anyOf``/``allOf``: ``schema`` is returned as-is;
    * mergeable: the flattened schema is returned;
    * not mergeable: ``schema`` is returned unchanged (root combinator kept)
      and one warning with the tool name and reason is logged.
    """
    if not isinstance(schema, dict) or not root_combinators(schema):
        return schema
    try:
        return flatten_root_combinator_schema(schema, policy=LENIENT_FLATTEN_POLICY)
    except ToolSchemaFlattenError as exc:
        logger.warning(
            "tool schema root combinator kept unflattened: tool=%s reason=%s",
            tool_name or _UNKNOWN_TOOL_NAME,
            exc.reason,
        )
        return schema


def _flatten_root_combinator(
    schema: dict[str, Any],
    *,
    combinator: str,
    policy: FlattenPolicy,
) -> dict[str, Any]:
    raw_branches = schema.get(combinator)
    if not isinstance(raw_branches, list) or not raw_branches:
        raise ToolSchemaFlattenError(f"input_schema.{combinator} must be a non-empty array")

    definitions = schema.get(_DEFS_KEY)
    defs = definitions if isinstance(definitions, dict) else {}
    branches = [_resolve_branch(branch, defs=defs) for branch in raw_branches]

    root_properties = schema.get("properties", {})
    if root_properties is not None and not isinstance(root_properties, dict):
        raise ToolSchemaFlattenError("root properties must be an object")
    root_fields: dict[str, Any] = {
        str(field): field_schema for field, field_schema in (root_properties or {}).items()
    }

    # Fields defined on the root win over whatever the branches say about them.
    merged_properties: dict[str, Any] = {
        field: deepcopy(field_schema) for field, field_schema in root_fields.items()
    }
    required_sets: list[set[str]] = []
    allow_union = combinator != _ALL_OF
    for branch in branches:
        if branch.get("type", _OBJECT_TYPE) != _OBJECT_TYPE:
            raise ToolSchemaFlattenError(f"{combinator} branches must be object schemas")
        properties = branch.get("properties", {})
        if not isinstance(properties, dict):
            raise ToolSchemaFlattenError(f"{combinator} branch properties must be an object")
        for field, field_schema in properties.items():
            field_name = str(field)
            if field_name in root_fields:
                continue
            _merge_property(
                merged_properties,
                field=field_name,
                incoming=field_schema,
                allow_union=allow_union,
            )
        required = branch.get("required", [])
        if not isinstance(required, list) or not all(isinstance(item, str) for item in required):
            raise ToolSchemaFlattenError(f"{combinator} branch required must be a string array")
        required_sets.append(set(required))

    if combinator == _ALL_OF:
        required = set().union(*required_sets)
    else:
        required = set.intersection(*required_sets) if required_sets else set()
    root_required = schema.get("required", [])
    if isinstance(root_required, list):
        required.update(item for item in root_required if isinstance(item, str))

    flattened = {
        key: deepcopy(item) for key, item in schema.items() if key not in _ROOT_KEYS_REBUILT
    }
    flattened["type"] = _OBJECT_TYPE
    if policy.infer_literal_types:
        _infer_literal_property_types(merged_properties)
    flattened["properties"] = merged_properties
    if required:
        flattened["required"] = sorted(required)
    if policy.additional_properties is AdditionalPropertiesMode.FORCE_BOOLEAN:
        flattened[_ADDITIONAL_PROPERTIES_KEY] = bool(schema.get(_ADDITIONAL_PROPERTIES_KEY, False))
    if _DEFS_KEY in schema and _references_defs(flattened):
        flattened[_DEFS_KEY] = deepcopy(schema[_DEFS_KEY])
    return flattened


def _resolve_branch(branch: Any, *, defs: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(branch, dict):
        raise ToolSchemaFlattenError("root combinator branches must be objects")
    reference = branch.get(_REF_KEY)
    if reference is None:
        return deepcopy(branch)
    if not isinstance(reference, str) or not reference.startswith(_DEFS_REF_PREFIX):
        raise ToolSchemaFlattenError(f"unsupported schema reference: {reference!r}")
    resolved = defs.get(reference[len(_DEFS_REF_PREFIX) :])
    if not isinstance(resolved, dict):
        raise ToolSchemaFlattenError(f"unresolved schema reference: {reference}")
    result = deepcopy(resolved)
    result.update({key: deepcopy(value) for key, value in branch.items() if key != _REF_KEY})
    return result


def _references_defs(value: Any) -> bool:
    """Whether any nested ``$ref`` still points into the root ``$defs``."""
    if isinstance(value, dict):
        reference = value.get(_REF_KEY)
        if isinstance(reference, str) and reference.startswith(_DEFS_REF_PREFIX):
            return True
        return any(_references_defs(item) for item in value.values())
    if isinstance(value, list):
        return any(_references_defs(item) for item in value)
    return False


def _merge_property(
    target: dict[str, Any],
    *,
    field: str,
    incoming: Any,
    allow_union: bool,
) -> None:
    if field not in target:
        target[field] = deepcopy(incoming)
        return
    existing = target[field]
    if existing == incoming:
        return
    if isinstance(existing, dict) and isinstance(incoming, dict):
        existing_shape = _without_annotations(existing)
        incoming_shape = _without_annotations(incoming)
        if existing_shape == incoming_shape:
            merged = deepcopy(existing)
            if existing.get("default") != incoming.get("default"):
                merged.pop("default", None)
            target[field] = merged
            return
        nullable = _merge_nullable_schemas(existing, incoming)
        if nullable is not None:
            target[field] = nullable
            return
        existing_literals = _literal_values(existing)
        incoming_literals = _literal_values(incoming)
        if (
            existing_literals
            and incoming_literals
            and _without_literals(existing_shape) == _without_literals(incoming_shape)
        ):
            target[field] = {
                **_without_literals(existing_shape),
                "enum": sorted(existing_literals | incoming_literals),
            }
            return
        merged_bounds = _merge_compatible_bounds(existing_shape, incoming_shape)
        if merged_bounds is not None:
            target[field] = merged_bounds
            return
    if field == _ACTION_FIELD and isinstance(existing, dict) and isinstance(incoming, dict):
        values = _literal_values(existing) | _literal_values(incoming)
        if values:
            target[field] = {"type": _STRING_TYPE, "enum": sorted(values)}
            return
    if allow_union and isinstance(existing, dict) and isinstance(incoming, dict):
        target[field] = _union_property(existing, incoming)
        return
    raise ToolSchemaFlattenError(f"conflicting schemas for property {field!r}")


def _union_property(existing: dict[str, Any], incoming: dict[str, Any]) -> dict[str, Any]:
    """Accept a value valid for any branch when branch shapes cannot be merged.

    Only used for ``oneOf``/``anyOf`` roots, where a field value only has to
    satisfy the branch it belongs to; ``allOf`` conflicts still fail closed.
    """
    branches: list[dict[str, Any]] = []
    for schema in (existing, incoming):
        members = (
            schema[_PROPERTY_UNION_COMBINATOR]
            if set(schema) == {_PROPERTY_UNION_COMBINATOR}
            else [schema]
        )
        for member in members:
            if member not in branches:
                branches.append(deepcopy(member))
    return {_PROPERTY_UNION_COMBINATOR: branches}


def _infer_literal_property_types(properties: dict[str, Any]) -> None:
    """Add ``type`` to untyped root properties whose literals share one JSON type."""
    for field_schema in properties.values():
        if not isinstance(field_schema, dict):
            continue
        if any(key in field_schema for key in _TYPE_DEFINING_KEYS):
            continue
        inferred = _literal_json_type(field_schema)
        if inferred is not None:
            field_schema["type"] = inferred


def literal_json_type(schema: dict[str, Any]) -> str | None:
    """Public alias of the literal type inference (shared with explicit-type shaping)."""
    return _literal_json_type(schema)


def _literal_json_type(schema: dict[str, Any]) -> str | None:
    """JSON type shared by every ``const``/``enum`` literal, or ``None``."""
    literals: list[Any] = []
    if "const" in schema:
        literals.append(schema["const"])
    if "enum" in schema:
        enum = schema["enum"]
        if not isinstance(enum, list):
            return None
        literals.extend(enum)
    if not literals:
        return None
    kinds = {_literal_kind(value) for value in literals}
    if None in kinds:
        return None
    if len(kinds) == 1:
        return kinds.pop()
    if kinds == {_INTEGER_TYPE, _NUMBER_TYPE}:
        return _NUMBER_TYPE
    return None


def _literal_kind(value: Any) -> str | None:
    # ``bool`` is a subclass of ``int``; check it first.
    if isinstance(value, bool):
        return _BOOLEAN_TYPE
    if isinstance(value, str):
        return _STRING_TYPE
    if isinstance(value, int):
        return _INTEGER_TYPE
    if isinstance(value, float):
        return _NUMBER_TYPE
    return None


def _literal_values(schema: dict[str, Any]) -> set[str]:
    values: set[str] = set()
    constant = schema.get("const")
    if isinstance(constant, str):
        values.add(constant)
    enum = schema.get("enum")
    if isinstance(enum, list):
        values.update(item for item in enum if isinstance(item, str))
    return values


def _without_annotations(schema: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in schema.items() if key not in _ANNOTATION_KEYS}


def _without_literals(schema: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in schema.items() if key not in _LITERAL_KEYS}


def _merge_nullable_schemas(
    existing: dict[str, Any],
    incoming: dict[str, Any],
) -> dict[str, Any] | None:
    """Broaden ``T`` / ``T|null`` branch properties to the nullable schema.

    Discriminated tool unions commonly describe the same field as required
    ``T`` in one action and optional nullable ``T`` in another (for example
    ``timeout: integer`` vs ``timeout: integer|null``). The root ``required``
    intersection already makes that field optional; keeping the nullable
    property schema preserves the value contract.
    """
    existing_shape = _nullable_shape(existing)
    incoming_shape = _nullable_shape(incoming)
    if existing_shape is None or incoming_shape is None:
        return None
    if (
        existing_shape.base != incoming_shape.base
        or existing_shape.nullable == incoming_shape.nullable
    ):
        return None

    nullable_schema = existing if existing_shape.nullable else incoming
    merged = deepcopy(nullable_schema)
    if existing.get("default") != incoming.get("default"):
        merged.pop("default", None)
    return merged


def _nullable_shape(schema: dict[str, Any]) -> _NullableShape | None:
    """Split a single-base-type schema into nullability and canonical base shape."""
    value = _without_annotations(schema)
    raw_type = value.get("type")
    if isinstance(raw_type, str) and raw_type != _NULL_TYPE:
        return _NullableShape(nullable=False, base=value)
    if isinstance(raw_type, list) and len(raw_type) == 2 and _NULL_TYPE in raw_type:
        base_types = [item for item in raw_type if item != _NULL_TYPE]
        if len(base_types) == 1 and isinstance(base_types[0], str):
            canonical = deepcopy(value)
            canonical["type"] = base_types[0]
            return _NullableShape(nullable=True, base=canonical)
        return None

    for combinator in _NULLABLE_COMBINATORS:
        branches = value.get(combinator)
        if not isinstance(branches, list) or len(branches) != 2:
            continue
        normalized_branches = [
            _without_annotations(branch) if isinstance(branch, dict) else {} for branch in branches
        ]
        null_branches = [branch for branch in normalized_branches if branch == {"type": _NULL_TYPE}]
        typed_branches = [
            branch
            for branch in normalized_branches
            if isinstance(branch.get("type"), str) and branch.get("type") != _NULL_TYPE
        ]
        if len(null_branches) != 1 or len(typed_branches) != 1:
            continue
        canonical = {key: deepcopy(item) for key, item in value.items() if key != combinator}
        for key, item in typed_branches[0].items():
            if key in canonical and canonical[key] != item:
                return None
            canonical[key] = deepcopy(item)
        return _NullableShape(nullable=True, base=canonical)
    return None


def _merge_compatible_bounds(
    existing: dict[str, Any],
    incoming: dict[str, Any],
) -> dict[str, Any] | None:
    bound_keys = _LOWER_BOUND_KEYS | _UPPER_BOUND_KEYS
    existing_base = {key: value for key, value in existing.items() if key not in bound_keys}
    incoming_base = {key: value for key, value in incoming.items() if key not in bound_keys}
    if existing_base != incoming_base:
        return None

    merged = deepcopy(existing_base)
    for key in _LOWER_BOUND_KEYS:
        left = existing.get(key)
        right = incoming.get(key)
        if isinstance(left, (int, float)) and isinstance(right, (int, float)):
            merged[key] = min(left, right)
    for key in _UPPER_BOUND_KEYS:
        left = existing.get(key)
        right = incoming.get(key)
        if isinstance(left, (int, float)) and isinstance(right, (int, float)):
            merged[key] = max(left, right)
    return merged


__all__ = [
    "LENIENT_FLATTEN_POLICY",
    "ROOT_COMBINATORS",
    "STRICT_FLATTEN_POLICY",
    "AdditionalPropertiesMode",
    "FlattenPolicy",
    "ToolSchemaFlattenError",
    "flatten_root_combinator_schema",
    "flatten_tool_parameters_for_chat",
    "literal_json_type",
    "root_combinators",
]
