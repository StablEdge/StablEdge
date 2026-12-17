"""``tool_search`` 里 MCP 条目的格式（设计 §12.1、§12.3）。

宿主的检索 / 定义结果在这里规整成模型看到的条目：带 ``kind=mcp``、来源服务器与作用域、
下一步用法；描述、title、注解、服务器 instructions 都是服务器自报的不可信内容，清洗并截断后
标注 ``trust=untrusted``。

契约字段：``annotations`` 只认 ``read_only / destructive / idempotent / open_world`` 四个布尔键，
``annotations_self_reported`` 是布尔（缺省按「自报」对待）；``title``、``instructions`` 可选；其余字段忽略。
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from typing import Any

from app.mcp.constants import (
    ANNOTATION_KEYS,
    ANNOTATIONS_SELF_REPORTED_KEY,
    KIND_FIELD,
    KIND_MCP,
    MCP_DESCRIPTION_MAX_CHARS,
    MCP_INSTRUCTIONS_MAX_CHARS,
    MCP_MAX_RESULTS_PER_SERVER,
    MCP_SCHEMA_MAX_BYTES,
    MCP_SUMMARY_MAX_CHARS,
)
from app.mcp.naming import is_mcp_tool_name
from app.mcp.text_clean import clean_text

TRUST_UNTRUSTED = "untrusted"
_SCHEMA_TRUNCATED_NOTE = "参数 Schema 过大，只列出顶层参数名；按工具描述与参数名填写。"
_USAGE = "先 tool_search(query='select:{name}') 取完整定义，再 call_deferred_tool(name='{name}', arguments={{…}})"
_DEFINITION_USAGE = "call_deferred_tool(name='{name}', arguments={{…}})；可能需要用户确认"
_TITLE_MAX_CHARS = 120
_SCOPE_MAX_CHARS = 40


def contract_annotations(raw: Any) -> dict[str, bool]:
    """只留契约里的四个注解键且值为布尔的项。"""
    if not isinstance(raw, Mapping):
        return {}
    return {key: raw[key] for key in ANNOTATION_KEYS if isinstance(raw.get(key), bool)}


def annotations_self_reported(item: Mapping[str, Any]) -> bool:
    """宿主没给或给的不是布尔时按「服务器自报」对待（保守）。"""
    value = item.get(ANNOTATIONS_SELF_REPORTED_KEY)
    return value if isinstance(value, bool) else True


def _base(item: Mapping[str, Any]) -> dict[str, Any] | None:
    name = str(item.get("name") or "")
    if not is_mcp_tool_name(name):
        return None
    entry: dict[str, Any] = {
        "name": name,
        KIND_FIELD: KIND_MCP,
        "server": clean_text(item.get("server"), _TITLE_MAX_CHARS, single_line=True),
        "scope": clean_text(item.get("scope"), _SCOPE_MAX_CHARS, single_line=True),
        "trust": TRUST_UNTRUSTED,
    }
    title = clean_text(item.get("title"), _TITLE_MAX_CHARS, single_line=True)
    if title:
        entry["title"] = title
    if annotations := contract_annotations(item.get("annotations")):
        entry["annotations"] = annotations
        entry[ANNOTATIONS_SELF_REPORTED_KEY] = annotations_self_reported(item)
    return entry


def search_entries(items: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """检索结果：每个服务器最多 5 条；该服务器的 instructions 只附在它的第一条上。"""
    per_server: dict[str, int] = {}
    out: list[dict[str, Any]] = []
    for item in items:
        entry = _base(item)
        if entry is None:
            continue
        server = entry["server"]
        count = per_server.get(server, 0)
        if count >= MCP_MAX_RESULTS_PER_SERVER:
            continue
        per_server[server] = count + 1
        entry["summary"] = clean_text(item.get("summary") or item.get("description"), MCP_SUMMARY_MAX_CHARS)
        if count == 0 and (notes := clean_text(item.get("instructions"), MCP_INSTRUCTIONS_MAX_CHARS)):
            entry["server_instructions"] = notes
        entry["usage"] = _USAGE.format(name=entry["name"])
        out.append(entry)
    return out


def _parameters(schema: Any) -> tuple[dict[str, Any], bool]:
    if not isinstance(schema, Mapping):
        return {"type": "object", "properties": {}}, False
    encoded = json.dumps(schema, ensure_ascii=False)
    if len(encoded.encode("utf-8")) <= MCP_SCHEMA_MAX_BYTES:
        return dict(schema), False
    properties = schema.get("properties")
    names = list(properties) if isinstance(properties, Mapping) else []
    reduced: dict[str, Any] = {"type": "object", "properties": {str(name): {} for name in names}}
    if isinstance(schema.get("required"), list):
        reduced["required"] = [str(name) for name in schema["required"]]
    return reduced, True


def definition_entries(items: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """``select:mcp__…`` 的完整定义：描述 ≤ 2,048 字符，inputSchema 原样（> 8 KB 只给顶层参数名）。"""
    out: list[dict[str, Any]] = []
    for item in items:
        entry = _base(item)
        if entry is None:
            continue
        entry["description"] = clean_text(item.get("description"), MCP_DESCRIPTION_MAX_CHARS)
        parameters, truncated = _parameters(item.get("input_schema"))
        entry["parameters"] = parameters
        if truncated:
            entry["parameters_note"] = _SCHEMA_TRUNCATED_NOTE
        entry["usage"] = _DEFINITION_USAGE.format(name=entry["name"])
        out.append(entry)
    return out
