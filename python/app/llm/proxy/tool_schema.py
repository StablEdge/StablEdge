"""模型出站工具 Schema 的统一规范化与本地校验。"""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Any, Final
from urllib.parse import unquote

from app.llm.proxy.union_schema import lift_union_fields

_SCHEMA_REF: Final = "$ref"
_DISCRIMINATOR: Final = "discriminator"
_DISCRIMINATOR_MAPPING: Final = "mapping"
#: 本地引用（同一份 parameters 内的 JSON Pointer）的前缀；``#`` 本身指根。
_LOCAL_REF_PREFIX: Final = "#"
_POINTER_SEPARATOR: Final = "/"
#: RFC 6901 转义：先还原 ``~1`` 再还原 ``~0``。
_POINTER_ESCAPES: Final = (("~1", "/"), ("~0", "~"))
#: 值是「名字 → 子 schema」映射的关键字：键是名字，不当关键字解读。
_NAMED_SCHEMA_KEYS: Final = frozenset({"properties", "patternProperties", "$defs", "definitions", "dependentSchemas"})
#: 值是实例数据、不是 schema 的关键字：里面的 ``$ref`` 字样不是引用。
_DATA_KEYS: Final = frozenset({"const", "enum", "default", "examples"})
_MISSING: Final = object()


def _resolve_pointer(root: Mapping[str, Any], ref: str) -> object:
    """按 JSON Pointer 在 ``root`` 里取 ``ref`` 指向的节点；取不到返回 ``_MISSING``。"""
    pointer = unquote(ref[len(_LOCAL_REF_PREFIX) :])
    if not pointer:
        return root
    if not pointer.startswith(_POINTER_SEPARATOR):
        return _MISSING
    node: object = root
    for raw in pointer[len(_POINTER_SEPARATOR) :].split(_POINTER_SEPARATOR):
        token = raw
        for escaped, plain in _POINTER_ESCAPES:
            token = token.replace(escaped, plain)
        if isinstance(node, Mapping) and token in node:
            node = node[token]
        elif isinstance(node, list) and token.isdigit() and int(token) < len(node):
            node = node[int(token)]
        else:
            return _MISSING
    return node


def _is_dangling(root: Mapping[str, Any], ref: object) -> bool:
    """本地引用指向不存在的节点；非本地引用（远程 URI、纯名字）无从判断，不算悬空。"""
    return isinstance(ref, str) and ref.startswith(_LOCAL_REF_PREFIX) and _resolve_pointer(root, ref) is _MISSING


def _drop_dangling(root: Mapping[str, Any], schema: object) -> None:
    if isinstance(schema, list):
        for item in schema:
            _drop_dangling(root, item)
        return
    if not isinstance(schema, dict):
        return
    if _is_dangling(root, schema.get(_SCHEMA_REF)):
        del schema[_SCHEMA_REF]
    discriminator = schema.get(_DISCRIMINATOR)
    if isinstance(discriminator, dict):
        mapping = discriminator.get(_DISCRIMINATOR_MAPPING)
        if isinstance(mapping, Mapping) and any(_is_dangling(root, target) for target in mapping.values()):
            del discriminator[_DISCRIMINATOR_MAPPING]
    for key, value in schema.items():
        if key in _DATA_KEYS or key == _DISCRIMINATOR:
            continue
        if key in _NAMED_SCHEMA_KEYS and isinstance(value, Mapping):
            _drop_dangling(root, list(value.values()))
        else:
            _drop_dangling(root, value)


def drop_dangling_refs(parameters: dict[str, Any]) -> None:
    """就地清掉指向不存在定义的本地引用；没有悬空引用时不动，重复调用结果不变。

    langchain 的 ``convert_to_openai_tool`` 展开 ``$ref`` 后删掉了 ``$defs``，但 pydantic 判别联合留下的
    ``discriminator.mapping``（``#/$defs/X``）没跟着删，出站 schema 里就有悬空引用。处理：

    - ``discriminator.mapping`` 里有任一悬空引用：整个 ``mapping`` 去掉，``propertyName`` 保留。分支都已内联、
      各自带判别字段的 ``const``，只靠 ``propertyName`` 就能选中分支；``mapping`` 不是 JSON Schema 关键字，
      无法改写成指向内联分支的稳定引用。
    - 其余位置的悬空 ``$ref``：去掉这个键（节点的其他键保留）。
    """
    _drop_dangling(parameters, parameters)


class InvalidToolSchemaError(ValueError):
    """工具 Schema 不满足 Model-Hub / Anthropic 的最小对象契约。"""


def normalize_tool_input_schema(tool: dict[str, Any]) -> dict[str, Any]:
    """补齐函数工具根对象 Schema，不改写 union 分支语义。

    根是 ``oneOf`` / ``anyOf`` 时把各分支的字段、共同必填字段和分支必填说明提到顶层（``union_schema``），
    不再只补一个空的 ``properties``——不认联合的模型只看顶层时会以为工具没有参数。
    随后清掉指向不存在定义的本地引用（``drop_dangling_refs``）。
    """
    normalized = copy.deepcopy(tool)
    function = normalized.get("function")
    if not isinstance(function, dict):
        return normalized

    parameters = function.get("parameters")
    if not isinstance(parameters, dict):
        parameters = {}
        function["parameters"] = parameters

    parameters.setdefault("type", "object")
    lift_union_fields(parameters)
    # 放在上提之后：上提会复制分支字段，复制出来的悬空引用也一并清掉。
    drop_dangling_refs(parameters)
    parameters.setdefault("properties", {})
    return normalized


def _fail(index: int, name: str, field: str) -> None:
    raise InvalidToolSchemaError(f"invalid tool schema: index={index} name={name or '<unknown>'} missing={field}")


def _validate_required_fields(
    schema: Any,
    *,
    index: int,
    name: str,
    path: str,
) -> None:
    if isinstance(schema, list):
        for item_index, item in enumerate(schema):
            _validate_required_fields(
                item,
                index=index,
                name=name,
                path=f"{path}[{item_index}]",
            )
        return
    if not isinstance(schema, dict):
        return

    required = schema.get("required")
    if required is not None:
        properties = schema.get("properties")
        if not isinstance(required, list) or not isinstance(properties, dict):
            _fail(index, name, f"{path}.properties")
        for field in required:
            if not isinstance(field, str) or field not in properties:
                _fail(index, name, f"{path}.properties.{field}")

    for key, value in schema.items():
        if key in {"required", "properties"}:
            if key == "properties" and isinstance(value, dict):
                for property_name, property_schema in value.items():
                    _validate_required_fields(
                        property_schema,
                        index=index,
                        name=name,
                        path=f"{path}.properties.{property_name}",
                    )
            continue
        _validate_required_fields(
            value,
            index=index,
            name=name,
            path=f"{path}.{key}",
        )


def validate_tool_schema(tool: dict[str, Any], index: int) -> None:
    """发送前拒绝上游必然返回 400 的工具 Schema。"""
    if tool.get("type") != "function":
        _fail(index, "", "type")
    function = tool.get("function")
    if not isinstance(function, dict):
        _fail(index, "", "function")
    name = function.get("name")
    if not isinstance(name, str) or not name.strip():
        _fail(index, "", "function.name")
    parameters = function.get("parameters")
    if not isinstance(parameters, dict):
        _fail(index, name, "function.parameters")
    if parameters.get("type") != "object":
        _fail(index, name, "function.parameters.type")
    if not isinstance(parameters.get("properties"), dict):
        _fail(index, name, "function.parameters.properties")
    _validate_required_fields(
        parameters,
        index=index,
        name=name,
        path="function.parameters",
    )


def normalize_and_validate_tools(tools: list[Any]) -> list[dict[str, Any]]:
    """规范化整批工具并在任何 HTTP 请求发出前完成校验。"""
    normalized: list[dict[str, Any]] = []
    for index, tool in enumerate(tools):
        if not isinstance(tool, dict):
            _fail(index, "", "tool")
        item = normalize_tool_input_schema(tool)
        validate_tool_schema(item, index)
        normalized.append(item)
    return normalized
