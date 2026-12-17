"""确认卡上用户改过的参数（审批协议的 `edits` 字段）：按工具设白名单。

批准结果默认只说「让不让它执行」。少数确认卡允许用户在卡上改参数（`conversation(action="create")`
的模型与思考强度、`schedule_create` 的去处与无人值守权限档），改过的值随批准回传。前端可被伪造，所以：

- 只收白名单里的键；其余键丢掉并记 warn，日志只写键名不写值；
- 只收非空字符串，超长丢掉；
- 采纳后由工具侧对改后的参数重新完整校验（见 `conversation_create_model`、`schedule_card.apply_edits`），
  校验不过按拒绝处理。

本模块只做过滤，不判断值是否合法。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from app.mcp.approval_choice import filter_mcp_edits
from app.mcp.constants import EDIT_KEY_PREFIX
from app.mcp.naming import is_mcp_tool_name
from app.tools.conversation_constants import (
    ACTION_CREATE,
    CONVERSATION_TOOL_NAME,
    CREATE_EFFORT_EDIT,
    CREATE_MODEL_ARG,
)
from app.tools.schedule_constants import SCHEDULE_CREATE_TOOL_NAME, SCHEDULE_EDITABLE_FIELDS

logger = logging.getLogger(__name__)

#: (工具名, action) → 允许用户在确认卡上改的参数键。没有 action 的工具用空串。
APPROVAL_EDITS_WHITELIST: Mapping[tuple[str, str], frozenset[str]] = {
    (CONVERSATION_TOOL_NAME, ACTION_CREATE): frozenset({CREATE_MODEL_ARG, CREATE_EFFORT_EDIT}),
    (SCHEDULE_CREATE_TOOL_NAME, ""): frozenset(SCHEDULE_EDITABLE_FIELDS),
}

#: 单个改动值的字符上限；模型 key / 显示名远短于此，超长一律视为异常输入。
APPROVAL_EDIT_VALUE_MAX_CHARS = 200


def editable_keys(tool_name: str, tool_input: Any) -> frozenset[str]:
    """这次调用的确认卡上允许用户改哪些参数；不允许时为空集。"""
    action = str(tool_input.get("action") or "") if isinstance(tool_input, Mapping) else ""
    return APPROVAL_EDITS_WHITELIST.get((tool_name, action), frozenset())


def filter_edits(approval_id: str, allowed: frozenset[str], edits: Any) -> dict[str, str]:
    """按白名单过滤回传的 edits；丢弃的键只记键名。"""
    if not isinstance(edits, Mapping) or not edits:
        return {}
    kept: dict[str, str] = {}
    dropped: list[str] = []
    for raw_key, value in edits.items():
        key = str(raw_key)
        text = value.strip() if isinstance(value, str) else ""
        if key not in allowed or not text or len(text) > APPROVAL_EDIT_VALUE_MAX_CHARS:
            dropped.append(key)
            continue
        kept[key] = text
    if dropped:
        logger.warning("approval %s: dropped edits not allowed for this card: %s", approval_id, sorted(dropped))
    if any(key.startswith(EDIT_KEY_PREFIX) for key in dropped):
        logger.warning("approval %s: MCP choice keys sent to a non-MCP card were ignored", approval_id)
    return kept


def card_edits(
    approval_id: str, session_key: str, allowed: frozenset[str], edits: Any, approved: bool
) -> dict[str, str]:
    """按卡片类型过滤 edits：MCP 卡（记账键是 ``mcp__…``）走 ``filter_mcp_edits``，拒绝时也收备注；其余只在批准时收。"""
    if is_mcp_tool_name(session_key):
        return filter_mcp_edits(approval_id, edits)
    return filter_edits(approval_id, allowed, edits) if approved else {}
