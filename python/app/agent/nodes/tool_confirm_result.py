"""确认门的返回值：阻断消息 + 各类可信审批证明。

单独成文件是为了让 `tool_confirm` 只保留确认流程本身；新增一类需要证明的写工具时，
只在这里加字段与 metadata 映射，`tool_execution` 不用跟着改。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.agent.services.knowledge_approval import KNOWLEDGE_APPROVAL_METADATA_KEY, KnowledgeApprovalAttestation
from app.agent.services.memory_approval import MEMORY_APPROVAL_METADATA_KEY, MemoryApprovalAttestation
from app.skills.constants import SKILL_INSTALL_APPROVAL_METADATA_KEY
from app.tools.conversation_constants import CREATE_EFFORT_EDIT_METADATA_KEY, CREATE_MODEL_EDIT_METADATA_KEY
from app.tools.rule_proposal_constants import RULE_PROPOSAL_METADATA_KEY
from app.tools.rule_proposal_contracts import RuleProposalAttestation
from app.tools.schedule_constants import SCHEDULE_CONFIRMATION_METADATA_KEY


@dataclass(frozen=True, slots=True)
class ToolConfirmationResult:
    """`confirm_before_run` 的结果；`blocked_message` 非空表示不执行工具。"""

    blocked_message: str = ""
    memory_attestation: MemoryApprovalAttestation | None = None
    rule_proposal_attestation: RuleProposalAttestation | None = None
    knowledge_attestation: KnowledgeApprovalAttestation | None = None
    #: 用户在 create 确认卡上改了模型时为 ``{"from": key, "to": 新值}``；工具按 ``to`` 重新校验。
    create_model_edit: dict[str, str] | None = None
    #: 用户在 create 确认卡上选定的思考强度（档位 id）；工具按最终模型重新校验。
    create_effort_edit: str | None = None
    #: Skill 安装提交的审批身份 ``{approval_id, thread_id}``；工具带给宿主核销票据，本身不构成授权。
    skill_install_claim: dict[str, str] | None = None
    #: 定时确认卡的批准证明（参数指纹 + 卡上最终去处 / 权限档，见 `schedule_card.confirmation`）。
    schedule_confirmation: dict[str, Any] | None = None

    def attestation_metadata(self) -> dict[str, Any]:
        """要注入工具 metadata 的审批证明（工具侧自行核对）；没有则为空。"""
        extra: dict[str, Any] = {}
        if self.memory_attestation is not None:
            extra[MEMORY_APPROVAL_METADATA_KEY] = self.memory_attestation.to_dict()
        if self.rule_proposal_attestation is not None:
            extra[RULE_PROPOSAL_METADATA_KEY] = self.rule_proposal_attestation.model_dump(mode="json")
        if self.knowledge_attestation is not None:
            extra[KNOWLEDGE_APPROVAL_METADATA_KEY] = self.knowledge_attestation.to_dict()
        if self.create_model_edit is not None:
            extra[CREATE_MODEL_EDIT_METADATA_KEY] = dict(self.create_model_edit)
        if self.create_effort_edit is not None:
            extra[CREATE_EFFORT_EDIT_METADATA_KEY] = self.create_effort_edit
        if self.skill_install_claim is not None:
            extra[SKILL_INSTALL_APPROVAL_METADATA_KEY] = dict(self.skill_install_claim)
        if self.schedule_confirmation is not None:
            extra[SCHEDULE_CONFIRMATION_METADATA_KEY] = dict(self.schedule_confirmation)
        return extra
