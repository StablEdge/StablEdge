"""Skill 安装提交在确认门里的宿主票据衔接。

宿主只认自己登记过、用户在确认卡上批准过的票据（`security/approval_ticket`）。所以弹卡前先把
本次调用登记到宿主（审批编号 + 预览令牌 + 候选），用户作答时宿主同步记下结果；确认通过后把
``{approval_id, thread_id}`` 注入工具 metadata，提交时带给宿主核销。免确认路径（安全确认关闭、
无人值守）不弹卡也不登记，由宿主 ``decide()`` 按本轮状态放行。

Q375：预览风险含强制确认码时，不论安全确认开关都要弹卡，且只单次有效。
"""

from __future__ import annotations

import logging
from typing import Any

from app.agent.services.unattended_policy import is_unattended_metadata
from app.skills.constants import (
    SKILL_INSTALL_ACTION_COMMIT,
    SKILL_INSTALL_FORCED_CONFIRM_RISK_CODES,
    SKILL_INSTALL_TOOL_NAME,
)
from app.skills.install_approval import REGISTER_UNAVAILABLE_MESSAGE, rejection_receipt

logger = logging.getLogger(__name__)

CLAIM_APPROVAL_ID = "approval_id"
CLAIM_THREAD_ID = "thread_id"


def is_skill_install_commit(tool_name: str, args: dict[str, Any]) -> bool:
    return tool_name == SKILL_INSTALL_TOOL_NAME and str(args.get("action") or "") == SKILL_INSTALL_ACTION_COMMIT


def _cached_preview(args: dict[str, Any]) -> dict[str, Any] | None:
    from app.tools.skill_install import _PREVIEW_APPROVAL_CACHE

    return _PREVIEW_APPROVAL_CACHE.get(str(args.get("preview_token") or ""))


def _risk_codes(preview: dict[str, Any]) -> set[str]:
    risks = list(preview.get("risks") or [])
    for candidate in preview.get("candidates") or []:
        risks.extend(candidate.get("risks") or [])
    return {str(risk.get("code") or "") for risk in risks if isinstance(risk, dict)}


def forced(tool_name: str, args: dict[str, Any]) -> bool:
    """预览风险命中 Q375 强制确认码（与宿主一样按整份预览的风险并集判定）。"""
    if not is_skill_install_commit(tool_name, args):
        return False
    preview = _cached_preview(args)
    return bool(preview and _risk_codes(preview) & SKILL_INSTALL_FORCED_CONFIRM_RISK_CODES)


def registration_payload(args: dict[str, Any], approval_id: str, thread_id: str) -> dict[str, Any]:
    """登记请求体：批量只带 id 列表，单个候选带 id + 哈希（与宿主 `ApprovalRegisterRequest` 一致）。"""
    payload: dict[str, Any] = {
        CLAIM_APPROVAL_ID: approval_id,
        CLAIM_THREAD_ID: thread_id,
        "preview_token": str(args.get("preview_token") or ""),
    }
    candidate_ids = args.get("candidate_ids")
    if candidate_ids:
        payload["candidate_ids"] = [str(item) for item in candidate_ids]
    else:
        payload["candidate_id"] = str(args.get("candidate_id") or "")
        payload["candidate_hash"] = str(args.get("candidate_hash") or "")
    return payload


async def register_ticket(
    tool_name: str,
    args: dict[str, Any],
    approval_id: str,
    thread_id: str,
    metadata: dict[str, Any],
) -> str:
    """弹卡前登记宿主票据；返回非空表示不弹卡，把该文本作为工具回执。"""
    if not is_skill_install_commit(tool_name, args) or is_unattended_metadata(metadata):
        return ""
    from app.tools.skill_install import _service

    try:
        await _service().register_approval(registration_payload(args, approval_id, thread_id))
    except Exception as error:
        receipt = rejection_receipt(error)
        if receipt is None:
            logger.exception("skill install approval registration failed")
        return receipt or REGISTER_UNAVAILABLE_MESSAGE
    return ""


def claim(tool_name: str, args: dict[str, Any], approval_id: str, thread_id: str) -> dict[str, str] | None:
    """确认通过后注入工具 metadata 的审批身份；非 Skill 安装提交为 None。"""
    if not is_skill_install_commit(tool_name, args):
        return None
    return {CLAIM_APPROVAL_ID: approval_id, CLAIM_THREAD_ID: thread_id}
