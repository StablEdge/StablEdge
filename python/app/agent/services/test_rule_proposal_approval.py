from app.agent.services.rule_proposal_approval import build_rule_proposal_attestation
from app.tools.rule_proposal_contracts import RuleProposalPreview


def test_receipt_id_is_bound_to_host_approval_id() -> None:
    preview = RuleProposalPreview(
        proposal_id="proposal-1",
        status="pending",
        workspace_uuid="workspace-1",
        member_id="member-1",
        member_name="primary",
        target_path="AGENTS.md",
        source_layer="workspace",
        scope_root="",
        target_kind="agents",
        target_backend="local",
        before_exists=True,
        before_hash="sha256:before",
        after_hash="sha256:after",
        proposal_revision="sha256:proposal",
        chain_revision="sha256:chain",
        unified_diff="diff",
        tracked=True,
        inherited_rules=[],
        override_impact=False,
        replaces_legacy=[],
        created_at_ms=1,
        expires_at_ms=9_999_999_999_999,
    )

    attestation = build_rule_proposal_attestation(
        preview=preview,
        parent_thread_id="thread-1",
        tool_call_id="call-1",
        approval_id="host-approval-1",
        approved=True,
        requested_action="propose",
    )

    assert attestation.receipt.receipt_id == "host-approval-1"
    assert attestation.receipt.member_id == preview.member_id
    assert attestation.receipt.target_path == preview.target_path
    assert attestation.receipt.proposal_revision == preview.proposal_revision
    assert attestation.receipt.chain_revision == preview.chain_revision
