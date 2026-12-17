use super::constants::*;
use super::types::{RuleProposalDecision, RuleProposalReceipt, RuleProposalStatus};
use super::{approval_grant, build_proposal, io, store, RuleProposalDraft};
use crate::storage::db::open_user_db;
use tempfile::tempdir;

fn proposal(
    root: &std::path::Path,
    before: &str,
    after: &str,
    status: RuleProposalStatus,
) -> super::types::StoredRuleProposal {
    let (mut proposal, preview) = build_proposal(RuleProposalDraft {
        workspace_uuid: "workspace-1".to_string(),
        thread_id: "thread-1".to_string(),
        tool_call_id: "call-1".to_string(),
        member_id: "workspace-1".to_string(),
        member_name: "primary".to_string(),
        target_path: TARGET_FILE_NAME.to_string(),
        scope_root: String::new(),
        target_kind: TARGET_KIND_AGENTS.to_string(),
        target_backend: TARGET_BACKEND_LOCAL.to_string(),
        chain_revision: io::content_hash(b"chain"),
        before_content: before.to_string(),
        after_content: after.to_string(),
        before_exists: true,
        tracked: true,
        inherited_rules: Vec::new(),
        override_impact: false,
        replaces_legacy: Vec::new(),
        now_ms: 1_000,
    })
    .unwrap();
    proposal.status = status;
    let conn = open_user_db(root).unwrap();
    store::insert_proposal(&conn, &proposal, &preview.unified_diff).unwrap();
    proposal
}

fn receipt(
    proposal: &super::types::StoredRuleProposal,
    id: &str,
    decision: RuleProposalDecision,
) -> RuleProposalReceipt {
    RuleProposalReceipt {
        receipt_id: id.to_string(),
        proposal_id: proposal.id.clone(),
        workspace_uuid: proposal.workspace_uuid.clone(),
        member_id: proposal.member_id.clone(),
        target_path: proposal.target_path.clone(),
        proposal_revision: proposal.proposal_revision.clone(),
        chain_revision: proposal.chain_revision.clone(),
        before_hash: proposal.before_hash.clone(),
        after_hash: proposal.after_hash.clone(),
        parent_thread_id: proposal.thread_id.clone(),
        tool_call_id: proposal.tool_call_id.clone(),
        decision,
        issued_at_ms: 1_000,
        expires_at_ms: proposal.expires_at_ms,
        policy_version: POLICY_VERSION,
    }
}

fn force_finalize_failure(conn: &rusqlite::Connection) {
    conn.execute_batch(
        "CREATE TRIGGER force_receipt_finalize_failure
         BEFORE UPDATE ON rule_proposal_receipt
         BEGIN SELECT RAISE(ABORT, 'forced finalize failure'); END;",
    )
    .unwrap();
}

fn assert_failed_audit(conn: &rusqlite::Connection, proposal_id: &str, event: &str) {
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM rule_proposal_audit
             WHERE proposal_id=?1 AND event=?2 AND result='failed'",
            [proposal_id, event],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1);
}

#[test]
fn operation_failure_restores_before_content() {
    let dir = tempdir().unwrap();
    let target = dir.path().join(TARGET_FILE_NAME);
    std::fs::write(&target, "before").unwrap();
    let proposal = proposal(dir.path(), "before", "after", RuleProposalStatus::Pending);
    let mut conn = open_user_db(dir.path()).unwrap();
    let approval = receipt(&proposal, "operation-fails", RuleProposalDecision::Apply);
    approval_grant::issue(&conn, &approval.receipt_id, true, 1_000).unwrap();

    let error = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Applied,
            event: AUDIT_APPLY,
            now_ms: 1_001,
        },
        || {
            io::atomic_write(&target, "partial")?;
            Err(format!("{ERROR_APPLY_FAILED}: forced operation failure"))
        },
        || io::atomic_write(&target, "before"),
    )
    .unwrap_err();
    assert!(error.starts_with(ERROR_APPLY_FAILED));
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "before");
    assert_failed_audit(&conn, &proposal.id, AUDIT_APPLY);
}

#[test]
fn database_finalize_failure_compensates_applied_file() {
    let dir = tempdir().unwrap();
    let target = dir.path().join(TARGET_FILE_NAME);
    std::fs::write(&target, "before").unwrap();
    let proposal = proposal(dir.path(), "before", "after", RuleProposalStatus::Pending);
    let mut conn = open_user_db(dir.path()).unwrap();
    force_finalize_failure(&conn);
    let approval = receipt(
        &proposal,
        "apply-finalize-fails",
        RuleProposalDecision::Apply,
    );
    approval_grant::issue(&conn, &approval.receipt_id, true, 1_000).unwrap();

    let error = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Applied,
            event: AUDIT_APPLY,
            now_ms: 1_001,
        },
        || io::atomic_write(&target, "after"),
        || io::atomic_write(&target, "before"),
    )
    .unwrap_err();
    assert!(error.starts_with(ERROR_APPLY_FAILED));
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "before");
    assert_failed_audit(&conn, &proposal.id, AUDIT_APPLY);
}

#[test]
fn database_finalize_failure_compensates_reverted_file() {
    let dir = tempdir().unwrap();
    let target = dir.path().join(TARGET_FILE_NAME);
    std::fs::write(&target, "after").unwrap();
    let proposal = proposal(dir.path(), "before", "after", RuleProposalStatus::Applied);
    let mut conn = open_user_db(dir.path()).unwrap();
    force_finalize_failure(&conn);
    let approval = receipt(
        &proposal,
        "revert-finalize-fails",
        RuleProposalDecision::Revert,
    );
    approval_grant::issue(&conn, &approval.receipt_id, true, 1_000).unwrap();

    let error = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Reverted,
            event: AUDIT_REVERT,
            now_ms: 1_001,
        },
        || io::atomic_write(&target, "before"),
        || io::atomic_write(&target, "after"),
    )
    .unwrap_err();
    assert!(error.starts_with(ERROR_APPLY_FAILED));
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "after");
    assert_failed_audit(&conn, &proposal.id, AUDIT_REVERT);
}

#[test]
fn compensation_failure_returns_stable_error_and_audits() {
    let dir = tempdir().unwrap();
    let target = dir.path().join(TARGET_FILE_NAME);
    std::fs::write(&target, "before").unwrap();
    let proposal = proposal(dir.path(), "before", "after", RuleProposalStatus::Pending);
    let mut conn = open_user_db(dir.path()).unwrap();
    let approval = receipt(&proposal, "compensation-fails", RuleProposalDecision::Apply);
    approval_grant::issue(&conn, &approval.receipt_id, true, 1_000).unwrap();

    let error = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Applied,
            event: AUDIT_APPLY,
            now_ms: 1_001,
        },
        || {
            io::atomic_write(&target, "partial")?;
            Err(format!("{ERROR_APPLY_FAILED}: forced operation failure"))
        },
        || Err(format!("{ERROR_APPLY_FAILED}: forced compensation failure")),
    )
    .unwrap_err();
    assert_eq!(error, ERROR_APPLY_FAILED);
    assert_failed_audit(&conn, &proposal.id, AUDIT_APPLY);
}
