"""Provider-neutral "explicit type" shaping of tool ``parameters`` schemas.

Selected per model by ``model_config.tool_schema_policy`` (migration 121,
:class:`app.domain.enums.tool_schema_policy_enum.ToolSchemaPolicy`); this
module never looks at a vendor or model name.

Some Chat Completions upstreams validate every schema node and reject a node
that carries constraints (``enum``, ``const``, ``format``, ``items`` ...) but
no ``type``. Pydantic emits exactly that for optional fields whose
constraints sit next to the union::

    {"anyOf": [{"type": "string"}, {"type": "null"}],
     "default": null, "enum": ["user", "project"], "description": "..."}

An untyped ``anyOf`` / ``oneOf`` on its own is fine (nested unions, multi-type
unions and ``"type": ["T", "null"]`` are accepted as-is). The rewrite
therefore keeps the schema semantics and only moves constraints to where a
``type`` lives:

* **push-down** — on an untyped ``anyOf`` / ``oneOf`` node, every keyword
  other than the annotations (``title`` / ``description`` / ``default`` /
  ``examples``) and definition containers is merged into **each non-null
  branch**; ``{"type": "null"}`` branches stay as they are; the outer node
  keeps only its annotations (``default`` keeps its original value). ``null``
  is removed from an ``enum`` pushed into a non-null branch (the null branch
  expresses it). A branch that already has the same keyword with a different
  value is left untouched and reported in one warning per tool.
* **literal types** — an untyped node with only ``const`` / ``enum`` literals
  gets the JSON type shared by the literals (``[T, "null"]`` when the literals
  include ``null``).
* **root object** — a root without ``type`` but with ``properties`` gets
  ``"type": "object"``.
* nested unions, multi-type unions and ``["T", "null"]`` type lists are left
  unchanged (:func:`flatten_nested_unions` exists but is not wired in).

The function never mutates its input and is idempotent.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any

from stabledge_mh.domain.enums.tool_schema_policy_enum import ToolSchemaPolicy
from stabledge_mh.infra.logging.logger import get_logger
from stabledge_mh.providers.llm.tool_schema_flatten import (
    flatten_tool_parameters_for_chat,
    literal_json_type,
)

logger = get_logger("model_hub.tool_schema_explicit_type")

_TYPE_KEY = "type"
_NULL_TYPE = "null"
_OBJECT_TYPE = "object"
_ENUM_KEY = "enum"
_CONST_KEY = "const"
_PROPERTIES_KEY = "properties"
_ITEMS_KEY = "items"
_ADDITIONAL_PROPERTIES_KEY = "additionalProperties"
_FUNCTION_KEY = "function"
_FUNCTION_NAME_KEY = "name"
_FUNCTION_PARAMETERS_KEY = "parameters"
_UNKNOWN_TOOL_NAME = "<unknown>"
_ROOT_PATH = "<root>"

_UNION_COMBINATORS: tuple[str, ...] = ("anyOf", "oneOf")
_ALL_COMBINATORS: tuple[str, ...] = ("anyOf", "oneOf", "allOf")
_DEFINITION_CONTAINERS: tuple[str, ...] = ("$defs", "definitions")
_ANNOTATION_KEYS: frozenset[str] = frozenset({"title", "description", "default", "examples"})
# Keys that stay on the outer node of a union instead of being pushed down.
_OUTER_ONLY_KEYS: frozenset[str] = _ANNOTATION_KEYS | frozenset(
    {*_DEFINITION_CONTAINERS, "$schema", "$id", "$comment"}
)
_TYPE_DEFINING_KEYS: frozenset[str] = frozenset({"type", "anyOf", "oneOf", "allOf", "$ref"})

JsonType = str | list[str]


@dataclass(frozen=True, slots=True)
class PushDownConflict:
    """A branch kept its own value for a keyword the outer node also set."""

    path: str
    keyword: str


@dataclass(slots=True)
class _ShapingContext:
    tool_name: str
    conflicts: list[PushDownConflict] = field(default_factory=list)


def apply_tool_schema_policy(
    schema: dict[str, Any],
    *,
    tool_name: str,
    policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH,
) -> dict[str, Any]:
    """Shape Anthropic-style ``input_schema`` into Chat ``parameters``.

    Always runs the provider-neutral root combinator flattening
    (:func:`flatten_tool_parameters_for_chat`). With ``passthrough`` the
    result is exactly what the converters produced before migration 121;
    with ``explicit_type`` :func:`make_property_types_explicit` runs on top.
    """
    flattened = flatten_tool_parameters_for_chat(schema, tool_name=tool_name)
    if policy != ToolSchemaPolicy.EXPLICIT_TYPE:
        return flattened
    return make_property_types_explicit(flattened, tool_name=tool_name)


def apply_tool_schema_policy_to_chat_tools(
    tools: list[dict[str, Any]],
    *,
    policy: ToolSchemaPolicy = ToolSchemaPolicy.PASSTHROUGH,
) -> list[dict[str, Any]]:
    """Apply the policy to already Chat-shaped ``{"type":"function", ...}`` tools.

    Used by the ``/v1/chat/completions`` adapters, whose ``request.tools`` are
    the registered MCP tools in OpenAI function shape. ``passthrough``
    returns ``tools`` itself (same object, untouched).
    """
    if policy != ToolSchemaPolicy.EXPLICIT_TYPE or not tools:
        return tools
    shaped: list[dict[str, Any]] = []
    for tool in tools:
        function = tool.get(_FUNCTION_KEY) if isinstance(tool, dict) else None
        parameters = function.get(_FUNCTION_PARAMETERS_KEY) if isinstance(function, dict) else None
        if not isinstance(function, dict) or not isinstance(parameters, dict):
            shaped.append(tool)
            continue
        explicit = make_property_types_explicit(
            parameters, tool_name=str(function.get(_FUNCTION_NAME_KEY) or "")
        )
        shaped.append({**tool, _FUNCTION_KEY: {**function, _FUNCTION_PARAMETERS_KEY: explicit}})
    return shaped


def make_property_types_explicit(schema: dict[str, Any], *, tool_name: str) -> dict[str, Any]:
    """Return a rewritten deep copy of ``schema`` (see module docstring).

    Non-dict input is returned unchanged. The input is never mutated and
    ``make_property_types_explicit(make_property_types_explicit(s)) ==
    make_property_types_explicit(s)``.
    """
    if not isinstance(schema, dict):
        return schema
    context = _ShapingContext(tool_name=tool_name or _UNKNOWN_TOOL_NAME)
    result = deepcopy(schema)
    # Root first, so a root that has ``properties`` next to a kept root
    # combinator is typed as an object instead of being pushed down.
    if _TYPE_KEY not in result and isinstance(result.get(_PROPERTIES_KEY), dict):
        result = {_TYPE_KEY: _OBJECT_TYPE, **result}
    _shape_node(result, path="", context=context)
    if context.conflicts:
        logger.warning(
            "tool schema push-down kept conflicting branch keywords: tool=%s conflicts=%s",
            context.tool_name,
            ", ".join(f"{item.path}:{item.keyword}" for item in context.conflicts),
        )
    return result


def flatten_nested_unions(node: dict[str, Any]) -> dict[str, Any]:
    """Splice members that are bare same-kind unions into their parent union.

    ``{"anyOf": [A, {"anyOf": [B, C]}]}`` -> ``{"anyOf": [A, B, C]}`` (same
    for ``oneOf``), duplicate members removed. Returns a new node; only the
    given node level is handled. Not wired into
    :func:`make_property_types_explicit`: nested unions are accepted by the
    upstreams observed so far. Kept as a small replaceable step.
    """
    result = deepcopy(node)
    for combinator in _UNION_COMBINATORS:
        members = result.get(combinator)
        if not isinstance(members, list):
            continue
        spliced: list[Any] = []
        for member in members:
            nested = (
                member.get(combinator)
                if isinstance(member, dict) and set(member) == {combinator}
                else None
            )
            for candidate in nested if isinstance(nested, list) else [member]:
                if candidate not in spliced:
                    spliced.append(candidate)
        result[combinator] = spliced
    return result


# ---------------------------------------------------------------------------
# internals (operate in place on the private deep copy)
# ---------------------------------------------------------------------------
def _shape_node(node: dict[str, Any], *, path: str, context: _ShapingContext) -> None:
    _push_down_union_constraints(node, path=path, context=context)
    _infer_literal_type(node)
    _shape_children(node, path=path, context=context)


def _shape_children(node: dict[str, Any], *, path: str, context: _ShapingContext) -> None:
    properties = node.get(_PROPERTIES_KEY)
    if isinstance(properties, dict):
        for name, child in properties.items():
            if isinstance(child, dict):
                _shape_node(
                    child, path=_child_path(path, f"{_PROPERTIES_KEY}.{name}"), context=context
                )
    items = node.get(_ITEMS_KEY)
    if isinstance(items, dict):
        _shape_node(items, path=_child_path(path, _ITEMS_KEY), context=context)
    elif isinstance(items, list):
        for index, child in enumerate(items):
            if isinstance(child, dict):
                _shape_node(
                    child, path=_child_path(path, f"{_ITEMS_KEY}[{index}]"), context=context
                )
    additional = node.get(_ADDITIONAL_PROPERTIES_KEY)
    if isinstance(additional, dict):
        _shape_node(additional, path=_child_path(path, _ADDITIONAL_PROPERTIES_KEY), context=context)
    for container in _DEFINITION_CONTAINERS:
        definitions = node.get(container)
        if isinstance(definitions, dict):
            for name, child in definitions.items():
                if isinstance(child, dict):
                    _shape_node(
                        child, path=_child_path(path, f"{container}.{name}"), context=context
                    )
    for combinator in _ALL_COMBINATORS:
        members = node.get(combinator)
        if isinstance(members, list):
            for index, child in enumerate(members):
                if isinstance(child, dict):
                    _shape_node(
                        child, path=_child_path(path, f"{combinator}[{index}]"), context=context
                    )


def _push_down_union_constraints(
    node: dict[str, Any], *, path: str, context: _ShapingContext
) -> None:
    """Move outer constraints of an untyped ``anyOf``/``oneOf`` into its non-null branches."""
    if _TYPE_KEY in node:
        return
    present = [key for key in _UNION_COMBINATORS if key in node]
    if len(present) != 1:
        return
    combinator = present[0]
    branches = node[combinator]
    # Every branch must be an object schema we can extend, and at least one
    # must be non-null; otherwise moving constraints would change semantics.
    if not isinstance(branches, list) or not all(isinstance(item, dict) for item in branches):
        return
    targets = [
        (index, branch) for index, branch in enumerate(branches) if not _is_null_branch(branch)
    ]
    if not targets:
        return
    pushable = {
        key: value
        for key, value in node.items()
        if key != combinator and key not in _OUTER_ONLY_KEYS
    }
    if not pushable:
        return
    for index, branch in targets:
        _merge_into_branch(
            branch,
            pushable,
            path=_child_path(path, f"{combinator}[{index}]"),
            context=context,
        )
    for key in pushable:
        del node[key]


def _merge_into_branch(
    branch: dict[str, Any],
    pushable: dict[str, Any],
    *,
    path: str,
    context: _ShapingContext,
) -> None:
    for keyword, value in pushable.items():
        incoming, usable = _non_null_constraint(keyword, value)
        if not usable:
            continue
        if keyword in branch:
            if branch[keyword] != incoming:
                context.conflicts.append(PushDownConflict(path=path or _ROOT_PATH, keyword=keyword))
            continue
        branch[keyword] = deepcopy(incoming)


def _non_null_constraint(keyword: str, value: Any) -> tuple[Any, bool]:
    """Constraint as it applies to a non-null branch; ``(value, False)`` = skip."""
    if keyword == _ENUM_KEY and isinstance(value, list):
        filtered = [item for item in value if item is not None]
        # ``enum: [null]`` only admits null, which the null branch expresses.
        return filtered, bool(filtered)
    if keyword == _CONST_KEY and value is None:
        return value, False
    return value, True


def _is_null_branch(branch: dict[str, Any]) -> bool:
    return branch.get(_TYPE_KEY) == _NULL_TYPE


def _infer_literal_type(node: dict[str, Any]) -> None:
    if any(key in node for key in _TYPE_DEFINING_KEYS):
        return
    inferred = _literal_type(node)
    if inferred is not None:
        node[_TYPE_KEY] = inferred


def _literal_type(node: dict[str, Any]) -> JsonType | None:
    literals: list[Any] = []
    if _CONST_KEY in node:
        literals.append(node[_CONST_KEY])
    if _ENUM_KEY in node:
        enum = node[_ENUM_KEY]
        if not isinstance(enum, list):
            return None
        literals.extend(enum)
    if not literals:
        return None
    non_null = [item for item in literals if item is not None]
    has_null = len(non_null) != len(literals)
    if not non_null:
        return _NULL_TYPE
    base = literal_json_type({_ENUM_KEY: non_null})
    if base is None:
        return None
    return [base, _NULL_TYPE] if has_null else base


def _child_path(parent: str, segment: str) -> str:
    return f"{parent}.{segment}" if parent else segment


__all__ = [
    "PushDownConflict",
    "apply_tool_schema_policy",
    "apply_tool_schema_policy_to_chat_tools",
    "flatten_nested_unions",
    "make_property_types_explicit",
]
