"""MCP 确认卡的选择（允许本次 / 本对话 / 始终允许工具 / 始终允许服务器 / 拒绝）与备注。

审批协议 ``ToolApprovalRequest`` 目前只有 approved / session_wide / edits；MCP 卡把选择放在
``edits`` 的 ``mcp_decision``、``mcp_note`` 两个键里回传（技术债：后续正式加进协议）。前端可被伪造，所以：

- 只有 MCP 卡接受这两个键；MCP 卡里出现其他键，整次选择按拒绝处理；
- decision 只认枚举值，未知值按拒绝；是否在宿主给的 choices 里由 ``resolve_decision`` 再核一次；
- note 去控制字符与零宽字符，截到 500 字符；
- ``approved=false`` 一律是拒绝（未批准时审批管理器不收 edits）。
"""

from __future__ import annotations

import logging
from collections.abc import Iterable, Mapping
from typing import Any, NamedTuple

from app.mcp.constants import (
    APPROVAL_NOTE_MAX_CHARS,
    DECISION_DENY,
    DECISION_ONCE,
    DECISIONS,
    EDIT_KEY_DECISION,
    EDIT_KEY_NOTE,
    MCP_EDIT_KEYS,
)
from app.mcp.text_clean import clean_text

logger = logging.getLogger(__name__)

#: 宿主没给 choices 时可选的最小集合。
DEFAULT_CHOICES: frozenset[str] = frozenset({DECISION_ONCE, DECISION_DENY})


class McpDecision(NamedTuple):
    decision: str
    note: str = ""

    @property
    def denied(self) -> bool:
        return self.decision == DECISION_DENY


def filter_mcp_edits(approval_id: str, edits: Any) -> dict[str, str]:
    """MCP 卡回传的 edits 白名单过滤；日志只写键名不写值。"""
    if not isinstance(edits, Mapping) or not edits:
        return {}
    keys = {str(key) for key in edits}
    note = clean_text(edits.get(EDIT_KEY_NOTE), APPROVAL_NOTE_MAX_CHARS)
    extra = keys - MCP_EDIT_KEYS
    if extra:
        logger.warning("approval %s: MCP card got unexpected edit keys %s; treated as deny", approval_id, sorted(extra))
        return {EDIT_KEY_DECISION: DECISION_DENY, **({EDIT_KEY_NOTE: note} if note else {})}
    kept: dict[str, str] = {}
    raw = edits.get(EDIT_KEY_DECISION)
    if raw is not None:
        decision = raw.strip() if isinstance(raw, str) else ""
        if decision not in DECISIONS:
            logger.warning("approval %s: MCP card got an unknown decision; treated as deny", approval_id)
            decision = DECISION_DENY
        kept[EDIT_KEY_DECISION] = decision
    if note:
        kept[EDIT_KEY_NOTE] = note
    return kept


def allowed_choices(choices: Any) -> frozenset[str]:
    """宿主 approval_required 里给的 choices（只认枚举值）；没给时用最小集合。拒绝恒可选。"""
    if not isinstance(choices, Iterable) or isinstance(choices, str | bytes):
        return DEFAULT_CHOICES
    picked = frozenset(str(choice) for choice in choices if str(choice) in DECISIONS)
    return (picked or DEFAULT_CHOICES) | {DECISION_DENY}


def resolve_decision(approved: bool, edits: Mapping[str, str], choices: Any) -> McpDecision:
    """把审批结果与 edits 合成最终选择：未批准、未知值、不在 choices 里都按拒绝。"""
    note = edits.get(EDIT_KEY_NOTE, "")
    if not approved:
        return McpDecision(DECISION_DENY, note)
    decision = edits.get(EDIT_KEY_DECISION) or DECISION_ONCE
    if decision not in allowed_choices(choices):
        return McpDecision(DECISION_DENY, note)
    return McpDecision(decision, note)
