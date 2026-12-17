"""system 静态段里的延迟工具清单（方案 §8.3）。"""

from __future__ import annotations

from app.tools.deferred_tool_constants import (
    CALL_DEFERRED_TOOL_NAME,
    DEFERRED_TOOL_SUMMARIES,
    TOOL_SEARCH_TOOL_NAME,
)

DEFERRED_TOOLS_TAG = "deferred_tools"
DEFERRED_TOOLS_INTRO = (
    "These tools are available but not in your tool list. Fetch the definition once with "
    f'{TOOL_SEARCH_TOOL_NAME}(query="select:<name>"), then call it with {CALL_DEFERRED_TOOL_NAME}(name, arguments).'
)


def _line(name: str) -> str:
    summary = DEFERRED_TOOL_SUMMARIES.get(name, "")
    return f"- {name}: {summary}" if summary else f"- {name}"


def deferred_tools_block(names: list[str]) -> str:
    """本轮可用但不在工具列表里的工具：名字与一句话用途。没有时返回空串。"""
    if not names:
        return ""
    lines = [f"<{DEFERRED_TOOLS_TAG}>", DEFERRED_TOOLS_INTRO, *(_line(name) for name in names)]
    return "\n".join([*lines, f"</{DEFERRED_TOOLS_TAG}>"])
