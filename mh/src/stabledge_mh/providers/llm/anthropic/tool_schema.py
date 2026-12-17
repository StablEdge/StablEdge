"""Anthropic-compatible normalization for client-supplied tool schemas."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from stabledge_mh.domain.exceptions.validation_exception import ValidationException
from stabledge_mh.providers.llm.tool_schema_flatten import (
    ROOT_COMBINATORS,
    STRICT_FLATTEN_POLICY,
    ToolSchemaFlattenError,
    flatten_root_combinator_schema,
)


def normalize_anthropic_tool_choice(
    tool_choice: str | dict[str, Any] | None,
) -> dict[str, Any] | None:
    """Normalize unified/OpenAI tool selection into Anthropic Messages shape."""
    if tool_choice is None:
        return None

    if isinstance(tool_choice, str):
        choice = tool_choice.strip()
        if choice == "auto":
            return {"type": "auto"}
        if choice in {"required", "any"}:
            return {"type": "any"}
        if choice == "none":
            return {"type": "none"}
        if choice:
            return {"type": "tool", "name": choice}
        raise _invalid_tool_choice("tool name must not be empty")

    if not isinstance(tool_choice, dict):
        raise _invalid_tool_choice("tool_choice must be a string or object")

    choice_type = str(tool_choice.get("type") or "").strip()
    if choice_type == "function":
        function = tool_choice.get("function")
        name = (
            str(function.get("name") or "").strip()
            if isinstance(function, dict)
            else str(tool_choice.get("name") or "").strip()
        )
        if not name:
            raise _invalid_tool_choice("function.name is required")
        return {"type": "tool", "name": name}

    if choice_type == "required":
        choice_type = "any"
    if choice_type in {"auto", "any", "none"}:
        normalized = deepcopy(tool_choice)
        normalized["type"] = choice_type
        return normalized
    if choice_type == "tool":
        name = str(tool_choice.get("name") or "").strip()
        if not name:
            raise _invalid_tool_choice("name is required when type='tool'")
        return deepcopy(tool_choice)

    raise _invalid_tool_choice(
        "type must be one of 'auto', 'any', 'required', 'function', 'tool', or 'none'"
    )


def normalize_anthropic_tools(
    tools: list[dict[str, Any]] | None,
) -> list[dict[str, Any]] | None:
    """Return Anthropic tool definitions with compatible root input schemas."""
    if tools is None:
        return None

    normalized: list[dict[str, Any]] = []
    for index, raw_tool in enumerate(tools):
        if not isinstance(raw_tool, dict):
            raise _invalid(index, "<unknown>", "tool must be an object")

        tool = _to_anthropic_tool(raw_tool, index=index)
        schema = tool.get("input_schema")
        if schema is None:
            # Anthropic server tools do not use custom input_schema.
            normalized.append(tool)
            continue
        if not isinstance(schema, dict):
            raise _invalid(index, _tool_name(tool), "input_schema must be an object")

        tool["input_schema"] = normalize_anthropic_input_schema(
            schema,
            tool_index=index,
            tool_name=_tool_name(tool),
        )
        normalized.append(tool)
    return normalized


def normalize_anthropic_input_schema(
    schema: dict[str, Any],
    *,
    tool_index: int,
    tool_name: str,
) -> dict[str, Any]:
    """Normalize one custom tool schema to Anthropic's accepted root shape.

    Root ``oneOf``/``anyOf``/``allOf`` are flattened by the shared strict
    policy (``app.providers.llm.tool_schema_flatten``); schemas that cannot be
    merged fail with a 400 because Anthropic rejects root combinators.
    """
    try:
        value = flatten_root_combinator_schema(schema, policy=STRICT_FLATTEN_POLICY)
    except ToolSchemaFlattenError as exc:
        raise _invalid(tool_index, tool_name, exc.reason) from exc

    value.setdefault("type", "object")
    if value.get("type") != "object":
        raise _invalid(tool_index, tool_name, "input_schema.type must be 'object'")

    properties = value.setdefault("properties", {})
    if not isinstance(properties, dict):
        raise _invalid(tool_index, tool_name, "input_schema.properties must be an object")

    for combinator in ROOT_COMBINATORS:
        if combinator in value:
            raise _invalid(
                tool_index,
                tool_name,
                f"input_schema root must not contain {combinator}",
            )
    value.pop("discriminator", None)
    value.pop("$defs", None)
    return value


def _to_anthropic_tool(raw_tool: dict[str, Any], *, index: int) -> dict[str, Any]:
    function = raw_tool.get("function")
    if isinstance(function, dict):
        name = str(function.get("name") or "")
        if not name:
            raise _invalid(index, "<unknown>", "function.name is required")
        return {
            "name": name,
            "description": str(function.get("description") or ""),
            "input_schema": function.get("parameters") or {},
        }

    tool = deepcopy(raw_tool)
    name = _tool_name(tool)
    if "input_schema" in tool and not name:
        raise _invalid(index, "<unknown>", "tool.name is required")
    return tool


def _tool_name(tool: dict[str, Any]) -> str:
    return str(tool.get("name") or "<unknown>")


def _invalid(index: int, name: str, reason: str) -> ValidationException:
    return ValidationException(
        f"invalid Anthropic tool schema: index={index} name={name} reason={reason}",
        status_code=400,
    )


def _invalid_tool_choice(reason: str) -> ValidationException:
    return ValidationException(
        f"invalid Anthropic tool_choice: {reason}",
        status_code=400,
    )


__all__ = [
    "normalize_anthropic_input_schema",
    "normalize_anthropic_tool_choice",
    "normalize_anthropic_tools",
]
