"""Prompt-cache 阶段与脱敏上下文元数据。

这里只向 wire 暴露 SHA-256 与计数；原始 system、tools、history 正文只在
进程内参与摘要计算，不进入 ``context_meta``。
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from app.llm.proxy.serialization import _messages_to_dicts
from app.primitives.messages import BaseMessage
from app.primitives.tools import BaseTool


def _canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def fingerprint(value: Any) -> str:
    digest = hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()
    return f"sha256:{digest}"


def tool_shape(tool: BaseTool) -> dict[str, Any]:
    args_schema = getattr(tool, "args_schema", None)
    if args_schema is None:
        schema: Any = {}
    elif isinstance(args_schema, dict):
        schema = args_schema
    elif hasattr(args_schema, "model_json_schema"):
        schema = args_schema.model_json_schema()
    elif hasattr(args_schema, "schema"):
        schema = args_schema.schema()
    else:
        schema = str(args_schema)
    return {
        "name": tool.name,
        "description": tool.description or "",
        "schema": schema,
    }


# 兼容仍引用旧私有名的测试/调用方；新代码统一使用公开构造器。
_tool_shape = tool_shape


def sort_tools(tools: list[BaseTool]) -> list[BaseTool]:
    """按最终 wire 工具形状排序，供 bind 与 fingerprint 共用。"""
    return sorted(tools, key=lambda tool: (tool.name, _canonical(tool_shape(tool))))


def structure_fingerprint(
    *,
    system_content: str,
    model_key: str,
    scope_fingerprint: str,
    invoked_skills: dict[str, Any],
    skill_allowed_tools: list[str],
    tools: list[BaseTool],
    request_options: dict[str, Any] | None = None,
) -> str:
    """会改变可缓存 system/tools 前缀的结构摘要。"""
    skills = [
        {
            "name": name,
            "fingerprint": info.get("fingerprint", ""),
            "loaded_section_ids": sorted(info.get("loaded_section_ids", [])),
            "is_fork": bool(info.get("is_fork", False)),
        }
        for name, info in sorted(invoked_skills.items())
    ]
    return fingerprint(
        {
            "system_fingerprint": fingerprint(system_content),
            "model_key": model_key,
            "scope_fingerprint": scope_fingerprint,
            "skills": skills,
            "skill_allowed_tools": sorted(set(skill_allowed_tools)),
            "tools": [tool_shape(tool) for tool in sort_tools(tools)],
            "request_options": request_options or {},
        }
    )


def next_cache_epoch(
    current: int,
    *,
    previous_structure_fingerprint: str,
    new_structure_fingerprint: str,
    compact_succeeded: bool,
    scope_changed: bool = False,
) -> int:
    """同一轮即使多个结构边界同时发生也只递增一次。"""
    structure_changed = bool(
        previous_structure_fingerprint and previous_structure_fingerprint != new_structure_fingerprint
    )
    return max(1, int(current)) + int(bool(compact_succeeded or structure_changed or scope_changed))


def build_context_meta(
    *,
    system_content: str,
    tools: list[BaseTool],
    messages: list[BaseMessage],
    compacted: bool,
    structure_fingerprint: str,
    scope_fingerprint: str,
    model_config_fingerprint: str = "",
) -> dict[str, Any]:
    """构造只含 hash/计数的上游诊断信息。"""
    tool_round_count = sum(1 for message in messages if getattr(message, "type", "") == "tool")
    return {
        "system_fingerprint": fingerprint(system_content),
        "tools_fingerprint": fingerprint([tool_shape(tool) for tool in sort_tools(tools)]),
        "history_prefix_fingerprint": fingerprint(_messages_to_dicts(messages)),
        "structure_fingerprint": structure_fingerprint,
        "scope_fingerprint": scope_fingerprint,
        "model_config_fingerprint": model_config_fingerprint,
        "compacted": bool(compacted),
        "message_count": len(messages),
        "tool_round_count": tool_round_count,
    }
