"""工具调用执行前的用户确认门（`tool_node` 的 HITL 入口）。

从 `tool_node` 抽出的原因不只是控制文件体积：确认逻辑原本散在两处分支（Agent 执行
安全确认、技能白名单），两者用**同一个** `approval_id`，同一次调用因此可能连着弹两
张确认卡——用户点完一次还得再点一次。收在这里后"一次调用最多问一次"是这一个函数
内部的顺序约束，改动时不容易再被拆散。

对外只有 [`confirm_before_run`] 一个入口：返回空串表示放行，返回非空表示不执行工具、
把该文本作为工具回执交给模型（拒绝 / 超时 / 参数不合规都是这条路径）。
"""

from __future__ import annotations

import logging
from typing import Any

from app.agent.eventbus.constants import SUBAGENT_CARD_KEYS
from app.agent.nodes import tool_confirm_identity_cli as identity_cli
from app.agent.nodes import tool_confirm_skill_install as install
from app.agent.nodes.tool_confirm_builder_shell import builder_shell_gate
from app.agent.nodes.tool_confirm_display import approval_input as _approval_input
from app.agent.nodes.tool_confirm_display import timeout_category as _timeout_category
from app.agent.nodes.tool_confirm_result import ToolConfirmationResult
from app.agent.nodes.tool_confirm_schedule import confirm_schedule_create, is_schedule_create
from app.agent.nodes.tool_confirm_sealed import confirm_sealed_run_script, sealed_run_script_target
from app.agent.nodes.tool_confirm_skill import confirm_skill_allowlist
from app.agent.services.approval_denial import denial_message
from app.agent.services.file_approval import (
    allows_turn_wide,
    build_agent_safety_event_extra,
    requires_agent_safety_confirmation,
    session_approval_key,
    validate_action_name_for_confirmation,
)
from app.agent.services.focus_risk import focus_confirm_timeout, focus_risk_reason
from app.agent.services.knowledge_approval import build_knowledge_attestation, prepare_knowledge_approval
from app.agent.services.memory_approval import APPROVAL_SCOPE_SINGLE_CALL, build_memory_attestation
from app.agent.services.memory_write_protocol import is_memory_write
from app.agent.services.rule_proposal_approval import (
    build_rule_proposal_attestation,
    prepare_rule_proposal,
    rule_proposal_display,
)
from app.agent.services.special_approval import integration_commit_needs_approval
from app.agent.services.tool_permissions import ApprovalOutcome, permission_manager
from app.agent.services.tool_protocol import is_browser_login_sharing_toggle, is_integration_commit, is_knowledge_write
from app.agent.services.unattended_policy import UNATTENDED_PROFILE_FULL, is_unattended_metadata
from app.config import config as app_config
from app.issues_gate.session_origin import with_session_origin
from app.primitives.config import RunnableConfig
from app.security_proxy import RustSecurityProxy
from app.skills.constants import SKILL_ACTION_RUN_SCRIPT
from app.task_builder.constants import shell_policy_allows_session
from app.tools.conversation_create_target import create_card, create_card_edits, is_conversation_create
from app.tools.public_errors import public_tool_error
from app.tools.rule_proposal_constants import (
    RULE_PROPOSAL_APPROVAL_KIND,
    RULE_PROPOSAL_APPROVAL_SCOPE,
    RULE_PROPOSAL_TOOL_NAME,
)

logger = logging.getLogger(__name__)


def approval_thread_id(metadata: dict[str, Any], config: RunnableConfig) -> str:
    """审批作用域用的 thread_id（`{thread_id}:{tool}:{call_id}` 的前缀）。

    metadata 里的 thread_id 是 langchain 从 `configurable` 顺带复制过来的，链路上任何
    一处重建 config 都可能把它丢掉；一旦丢掉，作用域退化成空串，「本次始终允许」就会
    在所有对话之间共享。显式回落 `configurable` 保证作用域始终是真实会话。
    """
    thread_id = str(metadata.get("thread_id") or "")
    if thread_id:
        return thread_id
    configurable = config.get("configurable")
    return str(configurable.get("thread_id") or "") if isinstance(configurable, dict) else ""


async def confirm_before_run(
    tool_name: str,
    tool_input: Any,
    tool_call_id: str,
    metadata: dict[str, Any],
    config: RunnableConfig,
) -> ToolConfirmationResult:
    """执行前问用户，并返回阻断消息与可信 Memory 审批证明。"""
    args = tool_input if isinstance(tool_input, dict) else {}
    if is_schedule_create(tool_name):  # 定时登记始终单独出卡，不看安全确认开关与本轮放行。
        return await confirm_schedule_create(args, approval_thread_id(metadata, config), tool_call_id, metadata, config)
    sealed_script = sealed_run_script_target(tool_name, args)
    if sealed_script is not None:
        approval_id = _approval_id("skill", tool_call_id, metadata, config)
        return await confirm_sealed_run_script(sealed_script, args, approval_id, metadata, config)
    if identity_blocked := identity_cli.blocked(tool_name, args, metadata):  # 本人身份 CLI：禁用子命令
        return ToolConfirmationResult(blocked_message=identity_blocked)
    safety_enabled = bool(metadata.get("agent_safety_confirmation_enabled", True))
    # 只有显式下发档位的任务画布副驾按面板档位管 shell；对话页任务档与普通对话同走通用判定。
    builder_shell = builder_shell_gate(tool_name, args, metadata, safety_enabled)
    is_builder_shell, builder_shell_policy, builder_shell_approval = builder_shell
    rule_proposal_write = tool_name == RULE_PROPOSAL_TOOL_NAME
    conversation_create = is_conversation_create(tool_name, args) and not is_unattended_metadata(metadata)
    if integration_commit_needs_approval(tool_name, args, metadata):
        from app.tools.delegate_branch import commit_blocked

        # 非 git 项目提交不了：审批前就拒，不让用户白批一次。
        if blocked := await commit_blocked(approval_thread_id(metadata, config)):
            return ToolConfirmationResult(blocked_message=blocked)
    # 专注对话里的高危终端命令：不受总开关影响，逐次确认。
    focus_risk = focus_risk_reason(tool_name, args, metadata)
    needs_safety = (
        requires_agent_safety_confirmation(
            tool_name,
            args,
            safety_enabled and (not is_builder_shell or builder_shell_approval),
        )
        or builder_shell_approval
        or rule_proposal_write
        or bool(focus_risk)
        or integration_commit_needs_approval(tool_name, args, metadata)
        or conversation_create
        or install.forced(tool_name, args)  # Q375：前置依赖 / 管理员权限的安装不受开关影响
        or identity_cli.forced(tool_name, args, metadata)  # 0.4.7 P3：开关开着时本人身份写必弹卡
    )

    session_key = session_approval_key(tool_name)
    if needs_safety:
        action_name_error = "" if rule_proposal_write else validate_action_name_for_confirmation(tool_name, args)
        if action_name_error:
            return ToolConfirmationResult(blocked_message=f"Error: {action_name_error}")
        event_extra = build_agent_safety_event_extra(tool_name, args)
        approval_timeout_seconds = app_config.approval_timeout_seconds
        if focus_risk:
            approval_timeout_seconds = focus_confirm_timeout(approval_timeout_seconds, metadata)
        event_extra["timeout_seconds"] = approval_timeout_seconds
        for key in SUBAGENT_CARD_KEYS:
            if metadata.get(key):
                event_extra[key] = metadata[key]
        if is_builder_shell:
            event_extra["approval_mode"] = builder_shell_policy
        memory_write, knowledge_write = is_memory_write(tool_name, args), is_knowledge_write(tool_name, args)
        # 长期记忆与云端知识库的写入、浏览器登录态共享开关、Q375 强制确认的 Skill 安装都只单次有效，
        # 不进会话 / 本轮放行（否则任何一张卡上的「本轮全部允许」都会顺带买断它们）。
        login_sharing = is_browser_login_sharing_toggle(tool_name, args)
        single_call_write = memory_write or knowledge_write or login_sharing or install.forced(tool_name, args)
        single_call_write = identity_cli.decorate(tool_name, args, event_extra) or single_call_write
        skill_script = tool_name == "skill" and str(args.get("action") or "") == SKILL_ACTION_RUN_SCRIPT
        integration_commit = is_integration_commit(tool_name, args)
        if single_call_write or skill_script or focus_risk or integration_commit or conversation_create:
            event_extra["approval_scope"] = APPROVAL_SCOPE_SINGLE_CALL
        if focus_risk:
            event_extra["risk_level"] = "high"
            event_extra["risk_reason"] = focus_risk
        rule_preview = None
        approval_input = _approval_input(tool_name, tool_input)
        approval_input = await with_session_origin(tool_name, tool_input, approval_input)
        if skill_script and args.get("network_hosts") is None:
            from app.skills.network_adapters import declared_network_hosts
            from app.skills.registry import get_shared_registry

            skill = get_shared_registry().get(str(args.get("skill_name") or ""))
            if skill is not None:
                declared_hosts, _sources = declared_network_hosts(skill)
                approval_input["network_hosts"] = declared_hosts
                approval_input["network_hosts_source"] = "declared"
        parent_thread_id = str(metadata.get("parent_thread_id") or approval_thread_id(metadata, config)).strip()
        approval_id = _approval_id(tool_name, tool_call_id, metadata, config)
        approval_input, blocked = await create_card(approval_input, parent_thread_id, metadata, conversation_create)
        blocked = blocked or await install.register_ticket(tool_name, args, approval_id, parent_thread_id, metadata)
        if memory_write:  # 与 conversation create 互斥，不会覆盖它的 blocked。
            from app.tools.memory_tools import prepare_memory_approval

            approval_input, blocked = await prepare_memory_approval(approval_input, args, parent_thread_id)
        if blocked:  # 目标项目 / 模型找不到或重名、记忆编号核对不过：不弹卡，把原因直接回给模型。
            return ToolConfirmationResult(blocked_message=blocked)
        if knowledge_write:
            knowledge_card, knowledge_blocked = await prepare_knowledge_approval(args, metadata, parent_thread_id)
            if knowledge_card is None:
                return ToolConfirmationResult(blocked_message=knowledge_blocked)
            approval_input = knowledge_card
        if rule_proposal_write:
            try:
                rule_preview = await prepare_rule_proposal(
                    RustSecurityProxy(app_config.rust_security_url),
                    tool_input=args,
                    parent_thread_id=parent_thread_id,
                    tool_call_id=tool_call_id,
                )
            except Exception as error:
                logger.exception("rule proposal preview failed")
                return ToolConfirmationResult(blocked_message=public_tool_error("rule_proposal", error))
            event_extra["approval_scope"] = RULE_PROPOSAL_APPROVAL_SCOPE
            event_extra["approval_mode"] = "once"
            event_extra["kind"] = RULE_PROPOSAL_APPROVAL_KIND
            approval_input = rule_proposal_display(rule_preview, str(args.get("action") or ""))
        approval_kwargs = {
            "approval_id": approval_id,
            "tool_name": tool_name,
            "tool_input": approval_input,
            "config": config,
            "event_extra": event_extra,
            "timeout_seconds": approval_timeout_seconds,
            "allow_session_wide": (
                not single_call_write
                and not skill_script
                and not rule_proposal_write
                and not (focus_risk or integration_commit or conversation_create)
                and (not is_builder_shell or shell_policy_allows_session(builder_shell_policy))
            ),
            "session_key": session_key,
            "timeout_category": _timeout_category(
                tool_name,
                args,
                session_key,
                memory_write=memory_write,
                skill_script=skill_script,
                rule_proposal=rule_proposal_write,
            ),
            # Builder 的 shell 档位自己管放行节奏，不并入对话级的「本轮全部允许」。
            "turn_wide_allowed": (
                allows_turn_wide(session_key)
                and not is_builder_shell
                and not single_call_write
                and not skill_script
                and not rule_proposal_write
                and not (focus_risk or integration_commit or conversation_create)
            ),
        }
        # 所有安全确认都保留显式 outcome。若经 bool 兼容包装器请求，TIMEOUT 会被压成
        # False 并误判为用户拒绝，既污染模型回执，也让前端难以解释真实终态。
        approval_outcome = await permission_manager.request_approval_outcome(**approval_kwargs)
        approved = approval_outcome is ApprovalOutcome.APPROVED
        # 安全确认已经把工具名与参数摆给用户看过了，下面的技能白名单不再用同一个
        # approval_id 追问第二遍——那只会让一次调用弹两张卡。
        if not approved:
            if rule_preview is not None:
                if approval_outcome is ApprovalOutcome.TIMEOUT:
                    try:
                        await RustSecurityProxy(app_config.rust_security_url).rule_proposal_timeout(
                            proposal_id=rule_preview.proposal_id,
                            thread_id=parent_thread_id,
                            tool_call_id=tool_call_id,
                        )
                    except Exception:
                        logger.exception("rule proposal timeout finalization failed")
                        return ToolConfirmationResult(
                            blocked_message=(
                                "Error: RULE_PROPOSAL_TIMEOUT_FINALIZE_FAILED: "
                                "审批已超时且规则未执行，但 Host 未能记录终态；请稍后重试。"
                            )
                        )
                    return ToolConfirmationResult(
                        blocked_message=(
                            "Error: RULE_PROPOSAL_APPROVAL_TIMEOUT: "
                            "审批确认卡超时未被处理，规则提案已过期；请重新发起并及时确认。"
                        )
                    )
                denial = build_rule_proposal_attestation(
                    preview=rule_preview,
                    parent_thread_id=parent_thread_id,
                    tool_call_id=tool_call_id,
                    approval_id=approval_id,
                    approved=False,
                    requested_action=str(args.get("action") or ""),
                )
                try:
                    await RustSecurityProxy(app_config.rust_security_url).rule_proposal_decide(
                        proposal_id=rule_preview.proposal_id,
                        thread_id=parent_thread_id,
                        decision="deny",
                        receipt=denial.receipt,
                    )
                except Exception:
                    logger.exception("rule proposal rejection finalization failed")
                    return ToolConfirmationResult(
                        blocked_message=(
                            "Error: RULE_PROPOSAL_REJECTION_FINALIZE_FAILED: "
                            "用户已拒绝且规则未执行，但 Host 未能记录拒绝终态；请稍后重试。"
                        )
                    )
                return ToolConfirmationResult(
                    blocked_message=("Error: RULE_PROPOSAL_REJECTED_BY_USER: 用户已拒绝该规则提案；规则未执行。")
                )
            message = denial_message(tool_name, args, approval_outcome)
            return ToolConfirmationResult(blocked_message=message)
        attestation = None
        # 记忆与知识库写入的证明都绑定同一组调用身份。
        call_identity = {
            "approval_id": approval_id,
            "tool_name": tool_name,
            "tool_input": args,
            "parent_thread_id": parent_thread_id,
            "tool_call_id": tool_call_id,
        }
        if memory_write:
            unattended = is_unattended_metadata(metadata)
            if unattended and metadata.get("unattended_profile") != UNATTENDED_PROFILE_FULL:
                return ToolConfirmationResult(blocked_message="Error: 只有无人值守 full 权限档可写入长期记忆。")
            attestation = build_memory_attestation(
                decision_source="unattended:full" if unattended else "user", **call_identity
            )
        rule_attestation = (
            build_rule_proposal_attestation(
                preview=rule_preview,
                parent_thread_id=parent_thread_id,
                tool_call_id=tool_call_id,
                approval_id=approval_id,
                approved=True,
                requested_action=str(args.get("action") or ""),
            )
            if rule_preview is not None
            else None
        )
        knowledge_attestation = build_knowledge_attestation(metadata, **call_identity) if knowledge_write else None
        model_edit, effort_edit = (
            create_card_edits(approval_id, approval_input) if conversation_create else (None, None)
        )
        return ToolConfirmationResult(
            memory_attestation=attestation,
            rule_proposal_attestation=rule_attestation,
            knowledge_attestation=knowledge_attestation,
            create_model_edit=model_edit,
            create_effort_edit=effort_edit,
            skill_install_claim=install.claim(tool_name, args, approval_id, parent_thread_id),
        )

    return await confirm_skill_allowlist(
        tool_name,
        args,
        metadata,
        config,
        approval_id=_approval_id(tool_name, tool_call_id, metadata, config),
        session_key=session_key,
        safety_enabled=safety_enabled,
    )


def _approval_id(
    tool_name: str,
    tool_call_id: str,
    metadata: dict[str, Any],
    config: RunnableConfig,
) -> str:
    return f"{approval_thread_id(metadata, config)}:{tool_name}:{tool_call_id}"
