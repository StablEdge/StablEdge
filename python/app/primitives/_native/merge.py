"""分片聚合的底层规则：content / dict / list 合并、宽松 JSON 解析、用量相加（复刻 langchain_core 1.7）。

这些规则决定流式聚合后 ``thinking`` 拼成全文、tool_call 分片按 ``index`` 合并、用量逐键相加等行为，
由黄金样本 ``chunk_merge.json`` 锁定。
"""

from __future__ import annotations

import json
import operator
from collections.abc import Callable
from typing import Any

from .constants import LC_AUTO_PREFIX, MERGE_INDEX_KEY, MERGE_KEEP_EQUAL_STR_KEYS, MERGE_OVERWRITE_INT_KEYS
from .message_types import UsageMetadata

Content = str | list[str | dict[Any, Any]]
_MAX_USAGE_DEPTH = 100
_NON_STANDARD = "non_standard"


def merge_content(first_content: Content | None, *contents: Content) -> Content:
    merged: Any = "" if first_content is None else first_content
    for content in contents:
        if isinstance(merged, str):
            if isinstance(content, str):
                merged += content
            else:
                merged = [merged, *content]
        elif isinstance(content, list):
            merged = merge_lists(merged, content)
        elif merged and isinstance(merged[-1], str):
            merged[-1] += content
        elif content == "":
            pass
        elif merged:
            merged.append(content)
    return merged


def merge_dicts(left: dict[str, Any], *others: dict[str, Any]) -> dict[str, Any]:  # noqa: C901 — 逐条复刻 LC 规则
    merged = left.copy()
    for right in others:
        for key, right_v in right.items():
            if key not in merged or (right_v is not None and merged[key] is None):
                merged[key] = right_v
            elif right_v is None:
                continue
            elif type(merged[key]) is not type(right_v):
                msg = f'additional_kwargs["{key}"] already exists in this message, but with a different type.'
                raise TypeError(msg)
            elif isinstance(merged[key], str):
                if (key == MERGE_INDEX_KEY and merged[key].startswith(LC_AUTO_PREFIX)) or (
                    key in MERGE_KEEP_EQUAL_STR_KEYS and merged[key] == right_v
                ):
                    continue
                merged[key] += right_v
            elif isinstance(merged[key], dict):
                merged[key] = merge_dicts(merged[key], right_v)
            elif isinstance(merged[key], list):
                merged[key] = merge_lists(merged[key], right_v)
            elif merged[key] == right_v:
                continue
            elif isinstance(merged[key], bool):
                raise TypeError(_unsupported_msg(key, merged[key]))
            elif isinstance(merged[key], int):
                merged[key] = right_v if key in MERGE_OVERWRITE_INT_KEYS else merged[key] + right_v
            else:
                raise TypeError(_unsupported_msg(key, merged[key]))
    return merged


def _unsupported_msg(key: str, value: Any) -> str:
    return f"Additional kwargs key {key} already exists in left dict and value has unsupported type {type(value)}."


def _mergeable_index(value: Any) -> bool:
    return isinstance(value, int) or (isinstance(value, str) and value.startswith(LC_AUTO_PREFIX))


def _same_slot(left: Any, right: dict[str, Any]) -> bool:
    return (
        isinstance(left, dict)
        and MERGE_INDEX_KEY in left
        and left[MERGE_INDEX_KEY] == right[MERGE_INDEX_KEY]
        and (left.get("id") in {None, ""} or right.get("id") in {None, ""} or left.get("id") == right.get("id"))
    )


def _strip_type(left: dict[str, Any], element: dict[str, Any]) -> dict[str, Any]:
    left_type = left.get("type")
    if left_type and element.get("type") == _NON_STANDARD and "value" in element:
        if left_type != _NON_STANDARD:
            return {"extras": {k: v for k, v in element["value"].items() if k != "type"}}
        stripped: dict[str, Any] = {"value": {k: v for k, v in element["value"].items() if k != "type"}}
        if MERGE_INDEX_KEY in element:
            stripped[MERGE_INDEX_KEY] = element[MERGE_INDEX_KEY]
        return stripped
    return {k: v for k, v in element.items() if k != "type"} if "type" in element else element


def merge_lists(left: list[Any] | None, *others: list[Any] | None) -> list[Any] | None:
    merged = left.copy() if left is not None else None
    for other in others:
        if other is None:
            continue
        if merged is None:
            merged = other.copy()
            continue
        for element in other:
            if isinstance(element, dict) and MERGE_INDEX_KEY in element and _mergeable_index(element[MERGE_INDEX_KEY]):
                slots = [i for i, existing in enumerate(merged) if _same_slot(existing, element)]
                if slots:
                    merged[slots[0]] = merge_dicts(merged[slots[0]], _strip_type(merged[slots[0]], element))
                else:
                    merged.append(element)
            else:
                merged.append(element)
    return merged


def merge_obj(left: Any, right: Any) -> Any:
    if left is None or right is None:
        return left if left is not None else right
    if type(left) is not type(right):
        msg = f"left and right are of different types. Left type:  {type(left)}. Right type: {type(right)}."
        raise TypeError(msg)
    if isinstance(left, str):
        return left + right
    if isinstance(left, dict):
        return merge_dicts(left, right)
    if isinstance(left, list):
        return merge_lists(left, right)
    if left == right:
        return left
    msg = (
        f"Unable to merge left={left!r} and right={right!r}. "
        "Both must be of type str, dict, or list, or else be two equal objects."
    )
    raise ValueError(msg)


def parse_partial_json(text: str, *, strict: bool = False) -> Any:  # noqa: C901 — 逐字符状态机，复刻 LC
    """解析可能被截断的 JSON：补齐未闭合的字符串和括号；仍失败就从尾部逐字符回退。"""
    try:
        return json.loads(text, strict=strict)
    except json.JSONDecodeError:
        pass
    new_chars: list[str] = []
    stack: list[str] = []
    inside_string = False
    escaped = False
    for char in text:
        new_char = char
        if inside_string:
            if char == '"' and not escaped:
                inside_string = False
            elif char == "\n" and not escaped:
                new_char = "\\n"
            elif char == "\\":
                escaped = not escaped
            else:
                escaped = False
        elif char == '"':
            inside_string = True
            escaped = False
        elif char == "{":
            stack.append("}")
        elif char == "[":
            stack.append("]")
        elif char in {"}", "]"}:
            if stack and stack[-1] == char:
                stack.pop()
            else:
                return None
        new_chars.append(new_char)
    if inside_string:
        if escaped:
            new_chars.pop()
        new_chars.append('"')
    stack.reverse()
    while new_chars:
        try:
            return json.loads("".join(new_chars + stack), strict=strict)
        except json.JSONDecodeError:
            new_chars.pop()
    return json.loads(text, strict=strict)


def _dict_int_op(
    left: dict[str, Any], right: dict[str, Any], op: Callable[[int, int], int], *, depth: int = 0
) -> dict[str, Any]:
    if depth >= _MAX_USAGE_DEPTH:
        msg = f"max_depth={_MAX_USAGE_DEPTH!r} exceeded, unable to combine dicts."
        raise ValueError(msg)
    combined: dict[str, Any] = {}
    # 键顺序：先左后右（LC 用 set 求并集、顺序随机；最终经 UsageMetadata 校验按字段声明顺序重排，结果一致）。
    for key in [*left, *(k for k in right if k not in left)]:
        lv, rv = left.get(key, 0), right.get(key, 0)
        if isinstance(lv, int) and isinstance(rv, int):
            combined[key] = op(lv, rv)
        elif isinstance(left.get(key, {}), dict) and isinstance(right.get(key, {}), dict):
            combined[key] = _dict_int_op(left.get(key, {}), right.get(key, {}), op, depth=depth + 1)
        else:
            types = [type(d[key]) for d in (left, right) if key in d]
            msg = f"Unknown value types: {types}. Only dict and int values are supported."
            raise ValueError(msg)
    return combined


def add_usage(left: UsageMetadata | None, right: UsageMetadata | None) -> UsageMetadata:
    if not (left or right):
        return UsageMetadata(input_tokens=0, output_tokens=0, total_tokens=0)
    if not (left and right):
        return left or right  # type: ignore[return-value]
    return UsageMetadata(**_dict_int_op(dict(left), dict(right), operator.add))  # type: ignore[typeddict-item]
