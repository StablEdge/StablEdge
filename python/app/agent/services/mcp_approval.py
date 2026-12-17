"""MCP 工具的有人值守确认：复用 ``tool_permission_request`` 确认卡通道（设计 §10.5、§12.4）。

审批由宿主判定（规则、硬规则、企业策略），宿主判定要问人时回 ``approval_required``，sidecar 在这里
弹卡等用户选择，再带着选择重新调用。约束：

- 卡片带 ``kind="mcp_tool"`` 与 ``mcp`` 字段（服务器、作用域、工具、注解、可选项）；完整参数在 tool_input；
- 「本轮全部允许」与 sidecar 侧「本轮不再询问」都不覆盖 MCP（``allow_session_wide=False``）：
  「本对话内允许」「始终允许」由宿主按 decision 记账；
- 选择经 ``edits`` 的 ``mcp_decision`` / ``mcp_note`` 回传，校验见 ``app.mcp.approval_choice``；
- 同一对话里一张卡选了「本对话内允许」「始终允许」并生效后，同一服务器还在等的卡由
  :func:`nudge_waiting_cards` 唤醒复查：宿主不再要审批就直接放行，否则同一张卡接着等。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, NamedTuple

from app.agent.eventbus.constants import SUBAGENT_CARD_KEYS
from app.agent.services.approval_recheck import Recheck
from app.agent.services.file_approval import allows_turn_wide
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.mcp.approval_choice import McpDecision, allowed_choices, resolve_decision
from app.mcp.approval_diff import changed_diff
from app.mcp.approval_release_constants import ASK_REASON_KEY, ASK_REASONS, RELEASING_DECISIONS
from app.mcp.catalog_format import annotations_self_reported, contract_annotations
from app.mcp.constants import (
    ANNOTATIONS_SELF_REPORTED_KEY,
    ANNOTATIONS_SOURCE_HOST,
    ANNOTATIONS_SOURCE_SERVER,
    APPROVAL_KIND_MCP_TOOL,
    CHANGED_DIFF_KEY,
    DECISION_DENY,
)
from app.mcp.naming import parse_mcp_tool_name
from app.mcp.text_clean import clean_text

_LABEL_MAX_CHARS = 120
_DESTINATION_MAX_CHARS = 255

#: 还在等用户的 MCP 卡：approval_id → (对话, 服务器)。只在 :func:`ask_mcp_approval` 等待期间登记。
_waiting: dict[str, tuple[str, str]] = {}


class ApprovalAnswer(NamedTuple):
    decision: McpDecision
    timed_out: bool = False


def approval_id_for(thread_id: str, tool_name: str, call_id: str) -> str:
    """与内置工具同格式 ``{thread_id}:{tool}:{call_id}``：前缀是审批作用域。"""
    return f"{thread_id}:{tool_name}:{call_id}"


def card_fields(approval: Mapping[str, Any]) -> dict[str, Any]:
    """确认卡上的 MCP 信息；全部是服务器 / 宿主给的文本，清洗后再下发。

    ``destination`` / ``requires_user_interaction`` / ``title`` / ``changed_diff``（定义变化，见
    ``app.mcp.approval_diff``）/ ``ask_reason``（安全档关仍要问的原因，只认登记过的值）是可选字段，
    其余未知字段忽略。
    """
    self_reported = annotations_self_reported(approval)
    fields: dict[str, Any] = {
        "server": clean_text(approval.get("server"), _LABEL_MAX_CHARS, single_line=True),
        "scope": clean_text(approval.get("scope"), _LABEL_MAX_CHARS, single_line=True),
        "tool": clean_text(approval.get("tool"), _LABEL_MAX_CHARS, single_line=True),
        "title": clean_text(approval.get("title"), _LABEL_MAX_CHARS, single_line=True),
        "annotations": contract_annotations(approval.get("annotations")),
        ANNOTATIONS_SELF_REPORTED_KEY: self_reported,
        "annotations_source": ANNOTATIONS_SOURCE_SERVER if self_reported else ANNOTATIONS_SOURCE_HOST,
        "choices": sorted(allowed_choices(approval.get("choices"))),
    }
    if destination := clean_text(approval.get("destination"), _DESTINATION_MAX_CHARS, single_line=True):
        fields["destination"] = destination
    if isinstance(approval.get("requires_user_interaction"), bool):
        fields["requires_user_interaction"] = approval["requires_user_interaction"]
    if (diff := changed_diff(approval.get(CHANGED_DIFF_KEY))) is not None:
        fields[CHANGED_DIFF_KEY] = diff
    reason = approval.get(ASK_REASON_KEY)
    if isinstance(reason, str) and reason in ASK_REASONS:
        fields[ASK_REASON_KEY] = reason
    return fields


async def ask_mcp_approval(
    *,
    tool_name: str,
    arguments: dict[str, Any],
    approval: Mapping[str, Any],
    approval_id: str,
    metadata: Mapping[str, Any],
    config: Any,
    timeout_seconds: float,
    recheck: Recheck | None = None,
) -> ApprovalAnswer:
    """弹 MCP 确认卡并等用户选择；超时、拒绝、非法选择都返回 deny。

    ``recheck`` 是被 :func:`nudge_waiting_cards` 唤醒时的复查；复查放行时调用方已拿到结果，
    这里照样按批准返回（决定是「仅本次」）。
    """
    event_extra: dict[str, Any] = {"kind": APPROVAL_KIND_MCP_TOOL, "mcp": card_fields(approval)}
    event_extra.update({key: metadata[key] for key in SUBAGENT_CARD_KEYS if metadata.get(key)})
    parsed = parse_mcp_tool_name(tool_name)
    if recheck is not None and parsed is not None:
        _waiting[approval_id] = (permission_manager.approval_scope_key(approval_id), parsed.server)
    try:
        outcome = await permission_manager.request_approval_outcome(
            approval_id=approval_id,
            tool_name=tool_name,
            tool_input=arguments,
            config=config,
            event_extra=event_extra,
            timeout_seconds=timeout_seconds,
            allow_session_wide=False,
            session_key=tool_name,
            turn_wide_allowed=allows_turn_wide(tool_name),
            recheck=recheck,
        )
    finally:
        _waiting.pop(approval_id, None)
    edits = permission_manager.take_edits(approval_id)
    if outcome is ApprovalOutcome.TIMEOUT:
        return ApprovalAnswer(McpDecision(DECISION_DENY), timed_out=True)
    return ApprovalAnswer(resolve_decision(outcome is ApprovalOutcome.APPROVED, edits, approval.get("choices")))


def nudge_waiting_cards(approval_id: str, server: str, decision: str) -> list[str]:
    """*approval_id* 这张卡的选择已生效：唤醒同一对话、同一服务器还在等的其他 MCP 卡，返回被唤醒的 id。

    只有会留下放行记录的选择（``RELEASING_DECISIONS``）才唤醒；放不放行仍由宿主按规则重新判定。
    """
    if decision not in RELEASING_DECISIONS:
        return []
    key = (permission_manager.approval_scope_key(approval_id), server)
    targets = [other for other, where in list(_waiting.items()) if where == key and other != approval_id]
    return [other for other in targets if permission_manager.nudge(other)]
