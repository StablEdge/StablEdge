"""工具列表层的两道守门合成一次询问（Q-49 Q2-D）。

- 间接执行（:mod:`app.issues_gate.policy`）：整工具属于间接执行的工具（任务图、插件 Worker）；
- 执行封顶（:mod:`app.issues_gate.exec_cap`，Q315）：整工具受封顶的工具（浏览器、联网读取、插件 Worker、
  任务图、MCP）。

两边要问的动作 / 类别去重后经 :func:`app.issues_gate.batch.denied_actions` 一次问齐；某个工具对应的任一项
不放行就从列表里去掉。terminal、skill、plugin_workspace 只有部分 action 受约束，留在列表里由调用层逐条拦。
拿不到会话 thread（不在任何会话里）时列表层不过滤、不问：调用层照样问宿主，宿主按「缺 thread」规则判。
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import TypeVar

from app.issues_gate import batch
from app.issues_gate.constants import CAP_WHOLE_TOOL_CATEGORIES, EXEC_CAP_CATEGORY_MCP_CALL, WHOLE_TOOL_ACTIONS
from app.mcp.constants import MCP_TOOL_PREFIX
from app.runtime.context import fs_scope_thread_id

T = TypeVar("T")


def whole_tool_category(name: str) -> str | None:
    """整个工具受执行封顶约束时的类别；MCP 工具按前缀判。"""
    if name in CAP_WHOLE_TOOL_CATEGORIES:
        return CAP_WHOLE_TOOL_CATEGORIES[name]
    return EXEC_CAP_CATEGORY_MCP_CALL if name.startswith(MCP_TOOL_PREFIX) else None


def gated_actions(name: str, *, indirect: bool = True, cap: bool = True) -> frozenset[str]:
    """这个工具在列表层要问的动作 / 类别（wire 值；``task_graph``、``plugin_worker`` 两边同值，合并成一项）。"""
    found: set[str] = set()
    if indirect and name in WHOLE_TOOL_ACTIONS:
        found.add(WHOLE_TOOL_ACTIONS[name])
    category = whole_tool_category(name) if cap else None
    if category is not None:
        found.add(category)
    return frozenset(found)


async def filter_gated_tools(tools: Sequence[T], *, indirect: bool = True, cap: bool = True) -> list[T]:
    """去掉本会话被宿主拒绝的整工具类工具；问不到同样去掉。整份列表只问宿主一次。"""
    tools = list(tools)
    per_tool = [gated_actions(getattr(t, "name", "") or "", indirect=indirect, cap=cap) for t in tools]
    wanted = frozenset().union(*per_tool)
    thread_id = (fs_scope_thread_id() or "").strip()
    if not wanted or not thread_id:
        return tools
    denied = await batch.denied_actions(thread_id, wanted)
    if not denied:
        return tools
    return [tool for tool, actions in zip(tools, per_tool, strict=True) if not actions & denied]
