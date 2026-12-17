"""确认卡上的工具定义变化 ``changed_diff``（设计 §10.4、§10.5）。

宿主在工具定义相对已确认快照有变化时，在审批卡里附 ``changed_diff: {previous, current}``，
两侧都是宿主 ``ToolDef`` 的序列化（``title`` / ``description`` / ``input_schema`` /
``output_schema`` / ``annotations`` / ``name`` / ``meta``）。这里只留会影响「工具做什么」的五个字段，
文本去控制字符并截断，过大的 Schema 只留顶层属性名——全部是服务器自报的不可信内容。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.mcp.constants import (
    CHANGED_DIFF_FIELDS,
    CHANGED_DIFF_SIDES,
    MCP_DESCRIPTION_MAX_CHARS,
    MCP_SCHEMA_MAX_BYTES,
)
from app.mcp.text_clean import clean_text

_TITLE_MAX_CHARS = 120
_TEXT_FIELDS: dict[str, tuple[int, bool]] = {
    "title": (_TITLE_MAX_CHARS, True),
    "description": (MCP_DESCRIPTION_MAX_CHARS, False),
}
#: 嵌套对象里单个字符串的上限（Schema 里的 description / enum 等）。
_NESTED_TEXT_MAX_CHARS = MCP_DESCRIPTION_MAX_CHARS
_PROPERTIES_KEY = "properties"


def _clean_value(value: Any) -> Any:
    if isinstance(value, str):
        return clean_text(value, _NESTED_TEXT_MAX_CHARS)
    if isinstance(value, Mapping):
        return {clean_text(str(key), _NESTED_TEXT_MAX_CHARS): _clean_value(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_clean_value(item) for item in value]
    return value if value is None or isinstance(value, bool | int | float) else None


def _bounded_object(value: Any) -> Any:
    """Schema / 注解：序列化后不超过 8 KB 原样（清洗后）给出，超出只给顶层属性名。"""
    if not isinstance(value, Mapping):
        return None
    cleaned = _clean_value(value)
    if len(json.dumps(cleaned, ensure_ascii=False).encode("utf-8")) <= MCP_SCHEMA_MAX_BYTES:
        return cleaned
    properties = cleaned.get(_PROPERTIES_KEY)
    names = list(properties) if isinstance(properties, Mapping) else list(cleaned)
    return {_PROPERTIES_KEY: {name: {} for name in names}}


def _side(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, Mapping):
        return None
    side: dict[str, Any] = {}
    for field in CHANGED_DIFF_FIELDS:
        if field in _TEXT_FIELDS:
            limit, single_line = _TEXT_FIELDS[field]
            text = clean_text(raw.get(field), limit, single_line=single_line)
            side[field] = text or None
        else:
            side[field] = _bounded_object(raw.get(field))
    return side


def changed_diff(raw: Any) -> dict[str, Any] | None:
    """宿主给的 ``changed_diff`` → ``{previous, current}``；没有或格式不对时 None（卡片不显示 diff）。

    ``previous`` 可能是 None（宿主找不到旧定义），``current`` 必须是对象。
    """
    if not isinstance(raw, Mapping):
        return None
    previous_key, current_key = CHANGED_DIFF_SIDES
    current = _side(raw.get(current_key))
    if current is None:
        return None
    return {previous_key: _side(raw.get(previous_key)), current_key: current}
