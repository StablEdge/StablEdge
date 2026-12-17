from __future__ import annotations

import time
from collections.abc import Mapping

from app.security_proxy import RustSecurityProxy
from app.tools.rule_proposal_constants import RULE_PROPOSAL_RECEIPT_TTL_MS
from app.tools.rule_proposal_contracts import (
    RuleProposalAttestation,
    RuleProposalPreview,
    RuleProposalReceipt,
)


async def prepare_rule_proposal(
    proxy: RustSecurityProxy,
    *,
    tool_input: Mapping[str, object],
    parent_thread_id: str,
    tool_call_id: str,
) -> RuleProposalPreview:
    action = str(tool_input.get("action") or "")
    if action == "propose":
        return await proxy.rule_proposal_preview(
            thread_id=parent_thread_id,
            tool_call_id=tool_call_id,
            member_id=str(tool_input.get("member_id") or "") or None,
            target_path=str(tool_input.get("target_path") or "AGENTS.md"),
            candidate_content=str(tool_input.get("candidate_content") or ""),
        )
    if action == "revert":
        return await proxy.rule_proposal_inspect(
            proposal_id=str(tool_input.get("proposal_id") or ""),
            thread_id=parent_thread_id,
        )
    raise ValueError("rule_proposal action must be propose or revert")


def build_rule_proposal_attestation(
    *,
    preview: RuleProposalPreview,
    parent_thread_id: str,
    tool_call_id: str,
    approval_id: str,
    approved: bool,
    requested_action: str,
) -> RuleProposalAttestation:
    now_ms = int(time.time() * 1000)
    decision = "deny" if not approved else ("revert" if requested_action == "revert" else "apply")
    receipt = RuleProposalReceipt(
        receipt_id=approval_id,
        proposal_id=preview.proposal_id,
        workspace_uuid=preview.workspace_uuid,
        member_id=preview.member_id,
        target_path=preview.target_path,
        proposal_revision=preview.proposal_revision,
        chain_revision=preview.chain_revision,
        before_hash=preview.before_hash,
        after_hash=preview.after_hash,
        parent_thread_id=parent_thread_id,
        tool_call_id=tool_call_id,
        decision=decision,
        issued_at_ms=now_ms,
        expires_at_ms=min(preview.expires_at_ms, now_ms + RULE_PROPOSAL_RECEIPT_TTL_MS),
    )
    return RuleProposalAttestation(preview=preview, receipt=receipt)


def rule_proposal_display(preview: RuleProposalPreview, action: str) -> dict[str, object]:
    return {
        "action": action,
        "action_name": "恢复项目规则" if action == "revert" else "更新项目规则",
        "proposal_id": preview.proposal_id,
        "workspace_uuid": preview.workspace_uuid,
        "member_id": preview.member_id,
        "member_name": preview.member_name,
        "target_path": preview.target_path,
        "source_layer": preview.source_layer,
        "scope_root": preview.scope_root,
        "target_kind": preview.target_kind,
        "target_backend": preview.target_backend,
        "before_exists": preview.before_exists,
        "before_hash": preview.before_hash,
        "after_hash": preview.after_hash,
        "proposal_revision": preview.proposal_revision,
        "chain_revision": preview.chain_revision,
        "unified_diff": preview.unified_diff,
        "tracked": preview.tracked,
        "inherited_rules": [rule.model_dump(mode="json") for rule in preview.inherited_rules],
        "override_impact": preview.override_impact,
        "replaces_legacy": preview.replaces_legacy,
        "expires_at_ms": preview.expires_at_ms,
    }
