"""docx 高风险 op（全部接受 / 全部拒绝修订、删除批注）的逐次审批：宿主票据 + 工具内单次审批卡。

做法与 cli_install / mcp_install 的 commit（Q359，``app.install_approval``）一致：

1. 生成 ``approval_id = {审批对话}:office:{tool_call_id}``，**先**向宿主登记票据
   （``POST /secure/office/docx/approval``，带路径与规范化后的整批 ChangeSet；宿主按 ChangeSet 算摘要绑定）；
   登记不上就不弹卡，把原因回给模型；
2. 弹单次审批卡（不进「本次始终允许」「本轮全部允许」）；用户作答经 Tauri 命令
   ``agent_submit_tool_approval`` 写进宿主票据——sidecar 能登记票据，但不能替用户批准；
3. 批准后把 ``{approval_id, thread_id}`` 随保存请求带给宿主一次性核销（对话、路径、ChangeSet 摘要都要一致）。

拒绝 / 超时 / 无人值守都不保存，回给模型一条带 ``OFFICE_OP_REQUIRES_APPROVAL`` 的明确说明。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any, Protocol

from app.agent.eventbus.constants import SUBAGENT_CARD_KEYS
from app.agent.services.card_timeouts import CARD_CATEGORY_FILE_EDIT
from app.agent.services.file_approval import AGENT_SAFETY_KIND
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.agent.services.tool_protocol import OFFICE_TOOL
from app.agent.services.unattended_policy import is_unattended_metadata
from app.install_approval.ticket import install_thread_id
from app.issues_gate.session_origin import with_session_origin
from app.office_docx.constants import (
    ACTION_APPLY,
    DOCX_APPROVAL_OP_LABELS,
    DOCX_APPROVAL_TITLE_PREFIX,
    DOCX_APPROVAL_TITLE_SEPARATOR,
    OFFICE_OP_REQUIRES_APPROVAL,
)
from app.primitives.config import ensure_config
from app.runtime.context import current_tool_call_id

logger = logging.getLogger(__name__)

CLAIM_APPROVAL_ID = "approval_id"
CLAIM_THREAD_ID = "thread_id"
_PREFIX = f"Error: [{OFFICE_OP_REQUIRES_APPROVAL}]"
DENIED_MESSAGE = (
    _PREFIX + " The user rejected this Word batch ({ops}); nothing was written. "
    "Do not retry it another way; follow the user's decision."
)
TIMEOUT_MESSAGE = (
    _PREFIX + " The approval card for this Word batch ({ops}) timed out; nothing was written. "
    "If it is still needed, ask again and remind the user to respond."
)
UNATTENDED_MESSAGE = (
    _PREFIX + " {ops} needs the user's approval each time and cannot run unattended; nothing was written."
)
NO_CALL_ID_MESSAGE = _PREFIX + " Cannot request approval for {ops}: missing conversation or tool call id."
REGISTER_FAILED_MESSAGE = (
    _PREFIX + " Could not register the approval for {ops} with the host; no card was shown and nothing was written: "
)


class DocxApprovalProxy(Protocol):
    async def office_docx_register_approval(
        self,
        *,
        approval_id: str,
        approval_thread_id: str,
        path: str,
        change_set: dict[str, Any],
        thread_id: str | None,
    ) -> dict[str, Any]: ...


def approval_title(ops: list[str]) -> str:
    return DOCX_APPROVAL_TITLE_PREFIX + DOCX_APPROVAL_TITLE_SEPARATOR.join(
        DOCX_APPROVAL_OP_LABELS.get(op, op) for op in ops
    )


def _event_extra(metadata: Mapping[str, Any], timeout_seconds: float) -> dict[str, Any]:
    extra: dict[str, Any] = {
        "kind": AGENT_SAFETY_KIND,
        "approval_scope": APPROVAL_SCOPE_SINGLE_CALL,
        "timeout_seconds": timeout_seconds,
    }
    extra.update({key: metadata[key] for key in SUBAGENT_CARD_KEYS if metadata.get(key)})
    return extra


async def request_docx_approval(
    proxy: DocxApprovalProxy,
    *,
    path: str,
    change_set: dict[str, Any],
    ops: list[str],
    path_thread_id: str | None,
) -> tuple[dict[str, str] | None, str]:
    """登记票据并弹单次审批卡：批准返回 ``(claim, "")``，否则 ``(None, 给模型的回执)``。"""
    from app.config import config as app_config

    config = ensure_config()
    metadata = dict(config.get("metadata") or {})
    names = ", ".join(ops)
    if is_unattended_metadata(metadata):
        return None, UNATTENDED_MESSAGE.format(ops=names)
    thread_id = install_thread_id(metadata, config)
    call_id = str(metadata.get("tool_call_id") or current_tool_call_id.get() or "")
    if not thread_id or not call_id:
        return None, NO_CALL_ID_MESSAGE.format(ops=names)
    approval_id = f"{thread_id}:{OFFICE_TOOL}:{call_id}"
    try:
        await proxy.office_docx_register_approval(
            approval_id=approval_id,
            approval_thread_id=thread_id,
            path=path,
            change_set=change_set,
            thread_id=path_thread_id,
        )
    except Exception as error:  # 宿主不认没登记的批准：登记失败就不弹卡
        logger.warning("docx approval registration failed: %s", error)
        return None, REGISTER_FAILED_MESSAGE.format(ops=names) + str(error)
    card: dict[str, Any] = {
        "action": ACTION_APPLY,
        "kind": "docx",
        "path": path,
        "action_name": approval_title(ops),
        "approval_required_ops": list(ops),
        "change_set": change_set,
    }
    card = await with_session_origin(OFFICE_TOOL, card, card)
    timeout_seconds = app_config.approval_timeout_seconds
    outcome = await permission_manager.request_approval_outcome(
        approval_id=approval_id,
        tool_name=OFFICE_TOOL,
        tool_input=card,
        config=config,
        event_extra=_event_extra(metadata, timeout_seconds),
        timeout_seconds=timeout_seconds,
        allow_session_wide=False,
        session_key=OFFICE_TOOL,
        turn_wide_allowed=False,
        timeout_category=CARD_CATEGORY_FILE_EDIT,
    )
    if outcome is ApprovalOutcome.APPROVED:
        return {CLAIM_APPROVAL_ID: approval_id, CLAIM_THREAD_ID: thread_id}, ""
    message = TIMEOUT_MESSAGE if outcome is ApprovalOutcome.TIMEOUT else DENIED_MESSAGE
    return None, message.format(ops=names)
