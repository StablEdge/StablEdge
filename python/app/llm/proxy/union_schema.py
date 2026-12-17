"""根是 ``oneOf`` / ``anyOf`` 的工具参数 schema：把各分支的字段提到顶层。

terminal、text_file 等判别联合工具的参数 schema 根上只有 ``oneOf`` + ``discriminator``。以前出站时只在根上补
``type: object`` 和空的 ``properties``；不认联合的模型（11-13 现场的 glm-5.3-flashx）只看顶层，读出来就是
「没有任何参数」，于是连发 ``terminal({})``。现在顶层也写清楚：

- ``properties``：各分支的字段并到顶层。同一字段在各分支写法一致（忽略 title / description / default /
  examples）的原样提上来；一边 ``string``、一边 ``string | null`` 的取可空那份；只差上下限的取更宽的限；各分支
  都是字符串字面量（判别字段 ``action`` 的 ``const``）的合成一个 ``enum``；其余写法冲突的不提（如 terminal 的
  ``timeout``：一边 ``integer``、一边 ``integer | null``），模型仍可从分支里看到。
- ``required``：所有分支都必填的字段（通常就是 ``action``）。
- ``description``：每个分支除判别字段外还必填哪些字段，例如 ``execute: action_name; wait: shell_id``。
- ``oneOf`` / ``discriminator`` 原样保留，认联合的模型和本地校验照旧。

合并口径只取 model-hub（生产 f18bf28 / 本地 a951967）Anthropic 展平里**严格合并**也认的那几条：它先按分支宽松
合并（合不了就合成 ``anyOf`` 并集），再把根上已有的 ``properties`` 严格并进去（不合成并集，写法不同就 400）。
所以这里能提上来的字段，必须是它分支合并时不走并集、结果与这里同形的字段；可空合并因此只认字符串
（它的 ``_merge_nullable_string_schemas``），``integer | null`` 之类一律不提。这样 Anthropic 路径展平后的
properties / required 不变，只多一句顶层说明。
"""

from __future__ import annotations

import copy
from collections.abc import Mapping
from typing import Any, Final

from app.llm.proxy.required_tool_args import resolve_local_ref

_UNION_KEYS: Final = ("oneOf", "anyOf")
_PROPERTIES: Final = "properties"
_REQUIRED: Final = "required"
_DESCRIPTION: Final = "description"
_DEFAULT: Final = "default"
_CONST: Final = "const"
_ENUM: Final = "enum"
_DISCRIMINATOR: Final = "discriminator"
_PROPERTY_NAME: Final = "propertyName"
#: 比较两份字段写法是否一致时忽略的注解键（与 model-hub 展平口径一致）。
_ANNOTATION_KEYS: Final = frozenset({"title", "description", "default", "examples"})
_LITERAL_KEYS: Final = frozenset({_CONST, _ENUM})
_ANY_OF: Final = "anyOf"
_NULL_SCHEMA: Final = {"type": "null"}
_TYPE: Final = "type"
#: 可空合并只认这个基础类型（model-hub 严格合并只放宽 ``string`` / ``string | null``）。
_NULLABLE_MERGE_TYPE: Final = "string"
#: 「某类型 | null」写成 ``anyOf`` 时的分支数。
_NULLABLE_BRANCH_COUNT: Final = 2
_LOWER_BOUND_KEYS: Final = ("minimum", "exclusiveMinimum", "minLength", "minItems")
_UPPER_BOUND_KEYS: Final = ("maximum", "exclusiveMaximum", "maxLength", "maxItems")
_BOUND_KEYS: Final = frozenset({*_LOWER_BOUND_KEYS, *_UPPER_BOUND_KEYS})

#: 顶层说明：每个分支除判别字段外的必填字段。
REQUIRED_SUMMARY_TEMPLATE: Final = "Required fields by {key}: {branches}."
REQUIRED_SUMMARY_BRANCH: Final = "{label}: {fields}"
REQUIRED_SUMMARY_NONE: Final = "none"
_SUMMARY_BRANCH_SEPARATOR: Final = "; "
_SUMMARY_FIELD_SEPARATOR: Final = ", "


def _shape(schema: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in schema.items() if key not in _ANNOTATION_KEYS}


def _without_literals(shape: Mapping[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in shape.items() if key not in _LITERAL_KEYS}


def _string_literals(schema: Mapping[str, Any]) -> set[str]:
    """字段的字符串字面量取值；不是纯字符串字面量时为空。"""
    values: set[str] = set()
    constant = schema.get(_CONST)
    if constant is not None:
        if not isinstance(constant, str):
            return set()
        values.add(constant)
    enum = schema.get(_ENUM)
    if enum is not None:
        if not isinstance(enum, list) or not all(isinstance(item, str) for item in enum):
            return set()
        values.update(enum)
    return values


def _nullable_base(shape: Mapping[str, Any]) -> tuple[bool, dict[str, Any]] | None:
    """``(是否可为 null, 去掉 null 分支后的写法)``；``anyOf`` 不是「某类型 | null」时返回 None。"""
    branches = shape.get(_ANY_OF)
    if branches is None:
        return False, dict(shape)
    if not isinstance(branches, list) or len(branches) != _NULLABLE_BRANCH_COUNT or _NULL_SCHEMA not in branches:
        return None
    other = next((branch for branch in branches if branch != _NULL_SCHEMA), None)
    if not isinstance(other, Mapping):
        return None
    base = {key: value for key, value in shape.items() if key != _ANY_OF}
    for key, value in _shape(other).items():
        if base.setdefault(key, value) != value:
            return None
    return True, base


def _merge_nullable(existing: Mapping[str, Any], incoming: Mapping[str, Any]) -> Mapping[str, Any] | None:
    """一边是 ``string``、一边是 ``string | null``：取可为 null 的那份（顶层不必填，放宽到可空）。

    其他类型（``integer | null`` 等）不合：model-hub 严格合并不认，提上去会和它分支合并出的并集写法冲突。
    """
    left = _nullable_base(_shape(existing))
    right = _nullable_base(_shape(incoming))
    if left is None or right is None or left[1] != right[1] or left[0] == right[0]:
        return None
    if left[1].get(_TYPE) != _NULLABLE_MERGE_TYPE:
        return None
    return existing if left[0] else incoming


def _merge_bounds(existing: Mapping[str, Any], incoming: Mapping[str, Any]) -> dict[str, Any] | None:
    """只有上下限不同（如 ``minimum`` 0 与 1）：取更宽的限；只一边有的限去掉。"""
    left = {key: value for key, value in existing.items() if key not in _BOUND_KEYS}
    right = {key: value for key, value in incoming.items() if key not in _BOUND_KEYS}
    if left != right:
        return None
    merged = copy.deepcopy(left)
    for keys, pick in ((_LOWER_BOUND_KEYS, min), (_UPPER_BOUND_KEYS, max)):
        for key in keys:
            low, high = existing.get(key), incoming.get(key)
            if isinstance(low, int | float) and isinstance(high, int | float):
                merged[key] = pick(low, high)
    return merged


def _merge_pair(existing: Mapping[str, Any], incoming: Mapping[str, Any]) -> dict[str, Any] | None:
    """两个分支里同一字段的写法合成一份；合不了返回 None。口径同 model-hub 的 Anthropic 展平。"""
    existing_shape, incoming_shape = _shape(existing), _shape(incoming)
    merged: Mapping[str, Any] | None = existing if existing_shape == incoming_shape else None
    if merged is None:
        merged = _merge_nullable(existing, incoming)
    if merged is not None:
        lifted = copy.deepcopy(dict(merged))
        if existing.get(_DEFAULT) != incoming.get(_DEFAULT):
            lifted.pop(_DEFAULT, None)
        return lifted
    left, right = _string_literals(existing), _string_literals(incoming)
    if left and right and _without_literals(existing_shape) == _without_literals(incoming_shape):
        lifted = {**copy.deepcopy(_without_literals(existing_shape)), _ENUM: sorted(left | right)}
        if isinstance(existing.get(_DESCRIPTION), str):
            lifted[_DESCRIPTION] = existing[_DESCRIPTION]
        return lifted
    return _merge_bounds(existing_shape, incoming_shape)


def _lifted(schemas: list[Mapping[str, Any]]) -> dict[str, Any] | None:
    """同一字段在各分支的写法 → 顶层写法；写法冲突时返回 None（不提）。"""
    lifted: dict[str, Any] | None = copy.deepcopy(dict(schemas[0]))
    for schema in schemas[1:]:
        lifted = _merge_pair(lifted, schema) if lifted is not None else None
    return lifted


def _branch_properties(branches: list[Mapping[str, Any]]) -> dict[str, list[Mapping[str, Any]]] | None:
    """字段 → 它在各分支里的写法（按分支顺序）；有分支不是对象 schema 时返回 None。"""
    by_field: dict[str, list[Mapping[str, Any]]] = {}
    unliftable: set[str] = set()
    for branch in branches:
        properties = branch.get(_PROPERTIES)
        if not isinstance(properties, Mapping):
            return None
        for field, schema in properties.items():
            if isinstance(schema, Mapping):
                by_field.setdefault(str(field), []).append(schema)
            else:
                unliftable.add(str(field))
    return {field: schemas for field, schemas in by_field.items() if field not in unliftable}


def _branch_required(branch: Mapping[str, Any]) -> list[str]:
    return [str(field) for field in branch.get(_REQUIRED) or []]


def _required_summary(parameters: Mapping[str, Any], branches: list[Mapping[str, Any]]) -> str:
    """「每个分支还必填哪些字段」的一句话；没有判别字段、或分支都只要判别字段时为空。"""
    discriminator = parameters.get(_DISCRIMINATOR)
    key = discriminator.get(_PROPERTY_NAME) if isinstance(discriminator, Mapping) else None
    if not isinstance(key, str) or not key:
        return ""
    parts: list[str] = []
    any_extra = False
    for branch in branches:
        properties = branch.get(_PROPERTIES)
        field_schema = properties.get(key) if isinstance(properties, Mapping) else None
        labels = sorted(_string_literals(field_schema)) if isinstance(field_schema, Mapping) else []
        if not labels:
            return ""
        extra = [field for field in _branch_required(branch) if field != key]
        any_extra = any_extra or bool(extra)
        fields = _SUMMARY_FIELD_SEPARATOR.join(extra) or REQUIRED_SUMMARY_NONE
        parts.extend(REQUIRED_SUMMARY_BRANCH.format(label=label, fields=fields) for label in labels)
    if not any_extra:
        return ""
    return REQUIRED_SUMMARY_TEMPLATE.format(key=key, branches=_SUMMARY_BRANCH_SEPARATOR.join(parts))


def lift_union_fields(parameters: dict[str, Any]) -> None:
    """就地把根联合各分支的字段、共同必填字段和分支必填说明写到顶层；根不是联合时不动。

    已有的顶层字段、``required`` 和 ``description`` 保留；重复调用结果不变。
    """
    union_key = next((key for key in _UNION_KEYS if isinstance(parameters.get(key), list) and parameters[key]), None)
    if union_key is None:
        return
    branches = [resolve_local_ref(parameters, branch) for branch in parameters[union_key]]
    by_field = _branch_properties(branches)
    root = parameters.setdefault(_PROPERTIES, {})
    if by_field is None or not isinstance(root, dict):
        return
    for field, schemas in by_field.items():
        lifted = None if field in root else _lifted(schemas)
        if lifted is not None:
            root[field] = lifted
    common = set.intersection(*(set(_branch_required(branch)) for branch in branches))
    existing = parameters.get(_REQUIRED)
    required = list(existing) if isinstance(existing, list) else []
    for field in _branch_required(branches[0]):
        if field in common and field in root and field not in required:
            required.append(field)
    if required:
        parameters[_REQUIRED] = required
    summary = _required_summary(parameters, branches)
    if summary and _DESCRIPTION not in parameters:
        parameters[_DESCRIPTION] = summary
