"""按动作开放给 Chat / researcher / 无人值守只读档的工具（不并入 ``READONLY_TOOLS``）。

``knowledge`` 整体是读写混合工具：这些面只拿到云盘只读动作（drive_*）。判定是默认拒绝的
具名白名单——新加的动作不登记进白名单就不会开放；写动作集合（``DRIVE_CLOUD_WRITE_ACTIONS`` /
``KNOWLEDGE_WRITE_ACTIONS`` / ``DRIVE_LOCAL_WRITE_ACTIONS``）只在测试里用来校验分类完整、无交集。
文本知识库原有动作对 Chat 的开放范围不在本模块调整。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.services.tool_protocol import READONLY_ACTIONS, canonical_tool_identity
from app.knowledge.constants import KNOWLEDGE_TOOL_NAME
from app.knowledge.drive_constants import DRIVE_READ_ACTIONS

#: knowledge 对只读面开放的动作：6 个云盘只读动作，显式列出（见 ``drive_constants.DRIVE_READ_ACTIONS``）。
KNOWLEDGE_DRIVE_READ_ACTIONS: frozenset[str] = DRIVE_READ_ACTIONS
#: 工具名 → 只读面可用的动作。
CHAT_ACTION_SCOPED_TOOLS: dict[str, frozenset[str]] = {KNOWLEDGE_TOOL_NAME: KNOWLEDGE_DRIVE_READ_ACTIONS}
CHAT_SCOPED_TOOL_NAMES: frozenset[str] = frozenset(CHAT_ACTION_SCOPED_TOOLS)
#: Chat 面各混合工具可用的动作（``READONLY_ACTIONS`` 加上按动作开放的工具，后者覆盖前者）。
CHAT_TOOL_ACTIONS: dict[str, frozenset[str]] = {**READONLY_ACTIONS, **CHAT_ACTION_SCOPED_TOOLS}


def is_chat_tool_call(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    """混合工具的这次调用是否在 Chat 面允许的动作内。"""
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return action in CHAT_TOOL_ACTIONS.get(canonical_name, frozenset())


def is_action_scoped_read(tool_name: str, tool_input: Mapping[str, Any] | None = None) -> bool:
    """是否为按动作开放工具的只读调用（如 knowledge 的 drive_list）。"""
    canonical_name, action = canonical_tool_identity(tool_name, tool_input)
    return action in CHAT_ACTION_SCOPED_TOOLS.get(canonical_name, frozenset())
