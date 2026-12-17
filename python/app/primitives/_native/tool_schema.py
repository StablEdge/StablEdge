"""工具 → OpenAI function calling 格式（复刻 langchain_core 1.7 ``utils/function_calling``）。

输出 ``{"type": "function", "function": {"name", "description", "parameters"}}``：``$ref`` 就地展开，去掉 ``$defs``、
顶层 title / description 和各层 title（属性名叫 ``title`` 的除外）。黄金样本 ``tool_schemas.json`` 锁定全部生产工具的结果。
"""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Any

from pydantic import BaseModel, PydanticInvalidForJsonSchema

from .constants import TOOL_TYPE_FUNCTION
from .json_schema import dereference_refs
from .tools import BaseTool

_TITLE = "title"
_PROPERTIES = "properties"
#: 这些 ``type`` 的 dict 已是工具定义，不再转换（与 langchain_core 的名单一致）。
_WELL_KNOWN_TOOL_TYPES = frozenset(
    {
        "function",
        "file_search",
        "computer",
        "computer_use_preview",
        "code_interpreter",
        "mcp",
        "image_generation",
        "web_search_preview",
        "web_search",
        "tool_search",
        "apply_patch",
        "namespace",
    }
)
_WEB_SEARCH_PREVIEW_PREFIX = "web_search_preview"
_FUNCTION_SCHEMA_KEYS = frozenset({"name", "description", "parameters", "strict"})
#: 没有参数 schema 的工具按「单个字符串参数」描述。
_SINGLE_STRING_PARAMS = {
    "properties": {"__arg1": {"title": "__arg1", "type": "string"}},
    "required": ["__arg1"],
    "type": "object",
}
_SCHEMA_HELP = (
    "\n\nTool argument schemas must be JSON-serializable. If your schema includes custom Python classes, consider:\n"
    "  1. Converting them to Pydantic models with JSON-compatible fields\n"
    "  2. Using primitive types (str, int, float, bool, list, dict) instead\n"
    "  3. Passing the data as serialized JSON strings\n\n"
)


def _is_web_search_preview(tool: dict[str, Any]) -> bool:
    return str(tool.get("type") or "").startswith(_WEB_SEARCH_PREVIEW_PREFIX)


def _rm_titles(kv: dict[str, Any], prev_key: str = "") -> dict[str, Any]:
    new_kv: dict[str, Any] = {}
    for k, v in kv.items():
        if k == _TITLE:
            if isinstance(v, dict) and prev_key == _PROPERTIES:
                new_kv[k] = _rm_titles(v, k)
        elif isinstance(v, dict):
            new_kv[k] = _rm_titles(v, k)
        else:
            new_kv[k] = v
    return new_kv


def _json_schema_to_function(schema: dict[str, Any], *, name: str | None, description: str | None) -> dict[str, Any]:
    schema = dereference_refs(schema)
    schema.pop("definitions", None)
    schema.pop("$defs", None)
    title = schema.pop(_TITLE, "")
    default_description = schema.pop("description", "")
    return {"name": name or title, "description": description or default_description, "parameters": _rm_titles(schema)}


def _model_to_function(model: type[BaseModel], *, name: str | None, description: str | None) -> dict[str, Any]:
    try:
        schema = model.model_json_schema()
    except PydanticInvalidForJsonSchema as e:
        msg = f"Failed to generate JSON schema for '{getattr(model, '__name__', str(model))}': {e}{_SCHEMA_HELP}"
        raise PydanticInvalidForJsonSchema(msg) from e
    return _json_schema_to_function(schema, name=name, description=description)


def _tool_to_function(tool: BaseTool) -> dict[str, Any]:
    schema = tool.tool_call_schema
    if not schema:
        return {"name": tool.name, "description": tool.description, "parameters": copy.deepcopy(_SINGLE_STRING_PARAMS)}
    if isinstance(schema, dict):
        return _json_schema_to_function(schema, name=tool.name, description=tool.description)
    if isinstance(schema, type) and issubclass(schema, BaseModel):
        return _model_to_function(schema, name=tool.name, description=tool.description)
    msg = f"Unsupported tool call schema: {schema}. Tool call schema must be a JSON schema dict or a Pydantic model."
    raise ValueError(msg)


def _set_additional_properties_false(schema: Any) -> Any:
    if not isinstance(schema, dict):
        return schema
    properties = schema.get(_PROPERTIES)
    if isinstance(properties, dict) and properties:
        schema["required"] = list(properties.keys())
    if "required" in schema or (_PROPERTIES in schema and not schema[_PROPERTIES]) or "additionalProperties" in schema:
        schema["additionalProperties"] = False
    for key in ("anyOf", "allOf"):
        for sub_schema in schema.get(key, ()):
            _set_additional_properties_false(sub_schema)
    for sub_schema in (schema.get(_PROPERTIES) or {}).values():
        _set_additional_properties_false(sub_schema)
    if "items" in schema:
        _set_additional_properties_false(schema["items"])
    for defs_key in ("$defs", "definitions"):
        if isinstance(schema.get(defs_key), dict):
            for sub_schema in schema[defs_key].values():
                _set_additional_properties_false(sub_schema)
    return schema


def convert_to_function_schema(
    function: Mapping[str, Any] | type | BaseTool, *, strict: bool | None = None
) -> dict[str, Any]:
    """支持：工具对象、pydantic 模型类、已是 OpenAI function 格式的 dict、带顶层 title 的 JSON schema dict。"""
    if strict and isinstance(function, dict):
        function = copy.deepcopy(function)
    if isinstance(function, dict) and "name" in function and "input_schema" in function:
        oai_function = {"name": function["name"], "parameters": function["input_schema"]}
        if "description" in function:
            oai_function["description"] = function["description"]
    elif isinstance(function, dict) and "name" in function:
        oai_function = {k: v for k, v in function.items() if k in _FUNCTION_SCHEMA_KEYS}
    elif isinstance(function, dict) and _TITLE in function:
        rest = function.copy()
        oai_function = {"name": rest.pop(_TITLE)}
        if "description" in rest:
            oai_function["description"] = rest.pop("description")
        if rest and _PROPERTIES in rest:
            oai_function["parameters"] = rest
    elif isinstance(function, type) and issubclass(function, BaseModel):
        oai_function = _model_to_function(function, name=None, description=None)
    elif isinstance(function, BaseTool):
        oai_function = _tool_to_function(function)
    else:
        msg = (
            f"Unsupported function\n\n{function}\n\n"
            "Functions must be passed in as Dict, pydantic.BaseModel, or BaseTool."
        )
        raise ValueError(msg)
    if strict is not None:
        if "strict" in oai_function and oai_function["strict"] != strict:
            msg = (
                f"Tool/function already has a 'strict' key with value {oai_function['strict']} which is different "
                f"from the explicit `strict` arg received strict={strict!r}."
            )
            raise ValueError(msg)
        oai_function["strict"] = strict
        if strict:
            oai_function["parameters"] = _set_additional_properties_false(oai_function["parameters"])
    return oai_function


def convert_to_tool_schema(tool: Mapping[str, Any] | type | BaseTool, *, strict: bool | None = None) -> dict[str, Any]:
    """已是工具格式的 dict（``type`` 为 ``function`` 等标准工具类型）原样返回，其余按 function 转换后包一层。"""
    if isinstance(tool, dict) and (tool.get("type") in _WELL_KNOWN_TOOL_TYPES or _is_web_search_preview(tool)):
        return tool
    return {"type": TOOL_TYPE_FUNCTION, "function": convert_to_function_schema(tool, strict=strict)}
