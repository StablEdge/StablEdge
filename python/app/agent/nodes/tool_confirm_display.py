"""确认卡的展示面：限时类别与展示参数。

从 `tool_confirm` 拆出：这里只决定"卡片怎么摆给用户看"，不决定"要不要问"。
"""

from __future__ import annotations

from typing import Any

from app.agent.services.card_timeouts import (
    CARD_CATEGORY_BROWSER,
    CARD_CATEGORY_FILE_EDIT,
    CARD_CATEGORY_INSTALL,
    CARD_CATEGORY_MEMORY,
    CARD_CATEGORY_OTHER,
    CARD_CATEGORY_RULE_PROPOSAL,
    CARD_CATEGORY_SHELL,
    CARD_CATEGORY_SKILL_SCRIPT,
)
from app.agent.services.file_approval import FILE_EDIT_KIND
from app.agent.services.memory_approval import memory_approval_display
from app.agent.services.memory_write_protocol import is_memory_write
from app.agent.services.special_approval import special_approval_display
from app.agent.services.tool_protocol import is_browser_login_sharing_toggle, is_terminal_execute
from app.cli.install_constants import CLI_INSTALL_TOOL_NAME
from app.mcp.install_constants import MCP_INSTALL_TOOL_NAME
from app.plugins.pack_constants import PLUGIN_PACK_TOOL_NAME
from app.skills.constants import SKILL_INSTALL_TOOL_NAME
from app.tools.plugin_worker_tool import PLUGIN_WORKER_TOOL_NAME
from app.tools.plugin_workspace_constants import PLUGIN_WORKSPACE_TOOL_NAME

_INSTALL_SESSION_KEYS = frozenset(
    {
        SKILL_INSTALL_TOOL_NAME,
        MCP_INSTALL_TOOL_NAME,
        CLI_INSTALL_TOOL_NAME,
        PLUGIN_WORKER_TOOL_NAME,
        PLUGIN_PACK_TOOL_NAME,
        PLUGIN_WORKSPACE_TOOL_NAME,
    }
)


def timeout_category(
    tool_name: str,
    args: dict[str, Any],
    session_key: str,
    *,
    memory_write: bool,
    skill_script: bool,
    rule_proposal: bool,
) -> str:
    """确认卡的限时类别：用户可在设置里按类别选择是否限时。"""
    if rule_proposal:
        return CARD_CATEGORY_RULE_PROPOSAL
    if memory_write:
        return CARD_CATEGORY_MEMORY
    if skill_script:
        return CARD_CATEGORY_SKILL_SCRIPT
    if is_browser_login_sharing_toggle(tool_name, args):
        return CARD_CATEGORY_BROWSER
    if session_key in _INSTALL_SESSION_KEYS:
        return CARD_CATEGORY_INSTALL
    if session_key == FILE_EDIT_KIND:
        return CARD_CATEGORY_FILE_EDIT
    if tool_name == "shell_execute" or is_terminal_execute(tool_name, args):
        return CARD_CATEGORY_SHELL
    return CARD_CATEGORY_OTHER


def approval_input(tool_name: str, tool_input: Any) -> Any:
    """构造确认卡展示参数，不改变真正传给工具的 schema 输入。"""
    if tool_name == SKILL_INSTALL_TOOL_NAME and isinstance(tool_input, dict):
        from app.tools.skill_install import build_skill_install_approval_input

        return build_skill_install_approval_input(tool_input)
    if tool_name == PLUGIN_WORKER_TOOL_NAME and isinstance(tool_input, dict):
        worker_id = str(tool_input.get("worker_id") or "").strip()
        method = str(tool_input.get("method") or "").strip()
        target = ".".join(part for part in (worker_id, method) if part)
        return {
            **tool_input,
            "action_name": f"调用插件 Worker：{target}" if target else "调用插件 Worker",
        }
    if is_memory_write(tool_name, tool_input if isinstance(tool_input, dict) else {}):
        return memory_approval_display(
            tool_name,
            tool_input if isinstance(tool_input, dict) else {},
        )
    special = special_approval_display(tool_name, tool_input)
    return tool_input if special is None else special
