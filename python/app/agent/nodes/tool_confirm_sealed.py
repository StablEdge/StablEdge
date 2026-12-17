"""企业加密（sealed）Skill 脚本的专用确认流程。

sealed 脚本按 api/07 Desktop 规则视为 `process.execute`（high）：逐次确认、不可关闭、
不可会话放行，与普通工具的确认门规则完全不同，因此从 `tool_confirm` 拆出单独维护；
`approval_id` 由调用方算好传入，避免反向依赖 `tool_confirm`。
"""

from __future__ import annotations

import logging
from typing import Any

from app.agent.eventbus.constants import META_SUBAGENT_INSTANCE_ID, META_SUBAGENT_LABEL, META_WORKER_ID
from app.agent.nodes.tool_confirm_result import ToolConfirmationResult
from app.agent.runtime.run_config import METADATA_PARENT_THREAD_ID
from app.agent.services.card_timeouts import CARD_CATEGORY_SKILL_SCRIPT
from app.agent.services.file_approval import AGENT_SAFETY_KIND, session_approval_key
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.agent.services.unattended_policy import is_unattended_metadata
from app.agent.skill_identity import SKILL_TOOL_NAME as _SKILL_TOOL_NAME
from app.config import config as app_config
from app.primitives.config import RunnableConfig
from app.skills.constants import SKILL_ACTION_RUN_SCRIPT

logger = logging.getLogger(__name__)

_DEFAULT_SCRIPT_TIMEOUT_SECONDS = 60
#: sealed 卡只透传这四个身份字段（不带 capability / name，沿用现值）。
_SUBAGENT_EVENT_KEYS = (META_WORKER_ID, META_SUBAGENT_INSTANCE_ID, META_SUBAGENT_LABEL, METADATA_PARENT_THREAD_ID)


def sealed_run_script_target(tool_name: str, args: dict[str, Any]):
    """`skill(run_script)` 指向 sealed 企业 Skill 时返回其元数据，否则 None。"""
    if tool_name != _SKILL_TOOL_NAME or str(args.get("action") or "") != SKILL_ACTION_RUN_SCRIPT:
        return None
    from app.skills.registry import get_shared_registry

    skill = get_shared_registry().resolve(
        str(args.get("skill_name") or "") or None,
        str(args.get("skill_uuid") or "") or None,
    )
    return skill if skill is not None and skill.is_sealed else None


async def confirm_sealed_run_script(
    skill: Any,
    args: dict[str, Any],
    approval_id: str,
    metadata: dict[str, Any],
    config: RunnableConfig,
) -> ToolConfirmationResult:
    """api/07 Desktop 规则：sealed 脚本 = `process.execute`（high），逐次确认、不可关闭、不可会话放行。"""
    from app.skills.local_tool_policy import (
        POLICY_VERSION,
        assess_run_script,
        confirmation_display,
        confirmation_expired_message,
        policy_denied_message,
        user_denied_message,
    )

    if is_unattended_metadata(metadata):
        # 无 UI 场景 high/destructive 默认拒绝（api/07 §10），不弹卡也不执行。
        return ToolConfirmationResult(
            blocked_message=policy_denied_message("无人值守会话不能执行企业加密 Skill 脚本。")
        )
    path = str(args.get("path") or "").strip().replace("\\", "/")
    argv = [str(item) for item in args.get("argv") or [] if isinstance(item, (str, int, float))]
    timeout_seconds = int(args.get("timeout_seconds") or _DEFAULT_SCRIPT_TIMEOUT_SECONDS)
    assessment = assess_run_script(skill, path=path, argv=argv)
    # sealed 脚本永远 ≥ high：这里不看 `agent_safety_confirmation_enabled`。
    display = confirmation_display(skill, assessment, path=path, argv=argv, timeout_seconds=timeout_seconds)
    event_extra: dict[str, Any] = {
        "kind": AGENT_SAFETY_KIND,
        "timeout_seconds": app_config.approval_timeout_seconds,
        "approval_scope": APPROVAL_SCOPE_SINGLE_CALL,
        "approval_mode": "once",
        "risk_level": assessment.effective_risk,
        "policy_version": POLICY_VERSION,
    }
    for key in _SUBAGENT_EVENT_KEYS:
        if metadata.get(key):
            event_extra[key] = metadata[key]
    outcome = await permission_manager.request_approval_outcome(
        approval_id=approval_id,
        tool_name=_SKILL_TOOL_NAME,
        tool_input=display,
        config=config,
        event_extra=event_extra,
        timeout_seconds=app_config.approval_timeout_seconds,
        allow_session_wide=False,
        session_key=session_approval_key(_SKILL_TOOL_NAME),
        turn_wide_allowed=False,
        timeout_category=CARD_CATEGORY_SKILL_SCRIPT,
    )
    if outcome is ApprovalOutcome.APPROVED:
        logger.info(
            "sealed skill script confirmed skill_uuid=%s version_uuid=%s risk=%s permissions=%s",
            skill.skill_uuid,
            skill.version_uuid,
            assessment.effective_risk,
            ",".join(assessment.permissions),
        )
        return ToolConfirmationResult()
    if outcome is ApprovalOutcome.TIMEOUT:
        return ToolConfirmationResult(blocked_message=confirmation_expired_message())
    return ToolConfirmationResult(blocked_message=user_denied_message())
