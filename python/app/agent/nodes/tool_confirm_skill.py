"""Skill 白名单闸：对话加载了声明 allowed-tools 的 Skill 后，白名单之外的调用先问用户。

从 `tool_confirm` 拆出。它是常规安全确认之后的第二道闸，只在安全确认没有弹卡时才走到；
只读调用（口径见 `readonly_calls.is_readonly_call`）直接放行——它们不改任何东西，
逐个弹卡只会打断用户。写类调用照旧问。
"""

from __future__ import annotations

from typing import Any

from app.agent.nodes.tool_confirm_result import ToolConfirmationResult
from app.agent.services.file_approval import allows_turn_wide
from app.agent.services.readonly_calls import is_readonly_call
from app.agent.services.tool_permissions import permission_manager
from app.agent.services.tool_protocol import tool_matches_allowlist
from app.agent.skill_identity import SKILL_TOOL_NAME
from app.mcp.naming import is_mcp_tool_name
from app.primitives.config import RunnableConfig
from app.tools.deferred_tool_constants import DEFERRED_META_TOOL_NAMES

SKILL_ALLOWED_TOOLS_KEY = "skill_allowed_tools"
_SKILL_DENIED_MESSAGE = "用户拒绝了工具 '{tool_name}' 的执行请求。请换一种方式完成任务，或使用推荐的工具。"


def needs_skill_allowlist_confirmation(
    tool_name: str,
    args: dict[str, Any],
    metadata: dict[str, Any],
    *,
    safety_enabled: bool,
) -> bool:
    """这次调用是否落在已加载 Skill 的白名单之外、且需要用户确认。"""
    skill_allowed = metadata.get(SKILL_ALLOWED_TOOLS_KEY) or []
    return bool(
        safety_enabled
        and skill_allowed
        and not tool_matches_allowlist(tool_name, args, frozenset(skill_allowed))
        and tool_name != SKILL_TOOL_NAME
        and tool_name not in DEFERRED_META_TOOL_NAMES
        and not is_mcp_tool_name(tool_name)  # MCP 的确认由宿主判定、mcp_adapter 弹卡
        and not is_readonly_call(tool_name, args)
    )


async def confirm_skill_allowlist(
    tool_name: str,
    args: dict[str, Any],
    metadata: dict[str, Any],
    config: RunnableConfig,
    *,
    approval_id: str,
    session_key: str,
    safety_enabled: bool,
) -> ToolConfirmationResult:
    """白名单之外的写类调用弹一次确认；其余直接放行。"""
    if not needs_skill_allowlist_confirmation(tool_name, args, metadata, safety_enabled=safety_enabled):
        return ToolConfirmationResult()
    approved = await permission_manager.request_approval(
        approval_id=approval_id,
        tool_name=tool_name,
        tool_input=args,
        config=config,
        session_key=session_key,
        turn_wide_allowed=allows_turn_wide(session_key),
    )
    return ToolConfirmationResult(
        blocked_message=("" if approved else _SKILL_DENIED_MESSAGE.format(tool_name=tool_name))
    )
