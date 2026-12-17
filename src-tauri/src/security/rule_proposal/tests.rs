use super::constants::*;
use super::types::{RuleProposalDecision, RuleProposalReceipt, RuleProposalStatus};
use super::{approval_grant, build_proposal, io, store, RuleProposalDraft};
use crate::storage::db::open_user_db;
use tempfile::tempdir;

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
        issued_at_ms: proposal.created_at_ms,
        expires_at_ms: proposal.expires_at_ms,
        policy_version: POLICY_VERSION,
    }
}

fn proposal(
    _root: &std::path::Path,
    before: &str,
    after: &str,
    before_exists: bool,
    tracked: bool,
) -> (
    super::types::StoredRuleProposal,
    super::types::RuleProposalPreview,
) {
    build_proposal(RuleProposalDraft {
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
        before_exists,
        tracked,
        inherited_rules: Vec::new(),
        override_impact: false,
        replaces_legacy: Vec::new(),
        now_ms: 1_000,
    })
    .unwrap()
}

#[test]
fn timeout_expires_pending_without_approval_receipt() {
    let dir = tempdir().unwrap();
    let (proposal, preview) = proposal(dir.path(), "before", "after", true, true);
    let mut conn = open_user_db(dir.path()).unwrap();
    store::insert_proposal(&conn, &proposal, &preview.unified_diff).unwrap();

    store::expire_pending(&mut conn, &proposal, 1_100).unwrap();

    let stored = store::load_proposal(&conn, &proposal.id)
        .unwrap()
        .expect("proposal");
    assert_eq!(stored.status, RuleProposalStatus::Expired);
    let audit: (String, String, Option<String>) = conn
        .query_row(
            "SELECT event,result,receipt_id FROM rule_proposal_audit
             WHERE proposal_id=?1 ORDER BY occurred_at_ms DESC LIMIT 1",
            [&proposal.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(audit, (AUDIT_TIMEOUT.into(), RESULT_EXPIRED.into(), None));
    assert_eq!(
        store::expire_pending(&mut conn, &proposal, 1_200).unwrap_err(),
        ERROR_ALREADY_DECIDED
    );
}

#[test]
fn apply_consumes_receipt_and_replay_is_rejected() {
    let dir = tempdir().unwrap();
    let workspace = dir.path().join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    let target = workspace.join(TARGET_FILE_NAME);
    std::fs::write(&target, "before").unwrap();
    let (proposal, preview) = proposal(&workspace, "before", "after", true, true);
    let mut conn = open_user_db(dir.path()).unwrap();
    store::insert_proposal(&conn, &proposal, &preview.unified_diff).unwrap();
    let approval = receipt(&proposal, "receipt-1", RuleProposalDecision::Apply);
    approval_grant::issue(&conn, &approval.receipt_id, true, 1_000).unwrap();

    store::decide_with_receipt(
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
    .unwrap();

    assert_eq!(std::fs::read_to_string(&target).unwrap(), "after");
    let replay = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Applied,
            event: AUDIT_APPLY,
            now_ms: 1_002,
        },
        || Ok(()),
        || Ok(()),
    )
    .unwrap_err();
    assert_eq!(replay, ERROR_RECEIPT_REPLAYED);
}

#[test]
fn tampered_receipt_is_rejected_before_write() {
    let dir = tempdir().unwrap();
    let workspace = dir.path().join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    let (proposal, preview) = proposal(&workspace, "", "rules", false, false);
    let mut conn = open_user_db(dir.path()).unwrap();
    store::insert_proposal(&conn, &proposal, &preview.unified_diff).unwrap();
    let mut approval = receipt(&proposal, "receipt-2", RuleProposalDecision::Apply);
    approval_grant::issue(&conn, &approval.receipt_id, true, 1_000).unwrap();
    approval.after_hash = io::content_hash(b"tampered");

    let error = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Applied,
            event: AUDIT_APPLY,
            now_ms: 1_001,
        },
        || panic!("tampered receipt must not reach write"),
        || panic!("tampered receipt must not reach compensation"),
    )
    .unwrap_err();

    assert_eq!(error, ERROR_RECEIPT_INVALID);
}

#[test]
fn tampered_member_target_or_chain_binding_is_rejected() {
    let dir = tempdir().unwrap();
    let (proposal, preview) = proposal(dir.path(), "", "rules", false, false);
    for (index, mutate) in [0, 1, 2].into_iter().enumerate() {
        let mut conn = open_user_db(dir.path()).unwrap();
        if index == 0 {
            store::insert_proposal(&conn, &proposal, &preview.unified_diff).unwrap();
        }
        let mut approval = receipt(
            &proposal,
            &format!("binding-receipt-{index}"),
            RuleProposalDecision::Apply,
        );
        match mutate {
            0 => approval.member_id = "other-member".to_string(),
            1 => approval.target_path = "nested/AGENTS.md".to_string(),
            2 => approval.chain_revision = io::content_hash(b"other-chain"),
            _ => unreachable!(),
        }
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
            || panic!("tampered target binding must not write"),
            || panic!("tampered target binding must not compensate"),
        )
        .unwrap_err();
        assert_eq!(error, ERROR_RECEIPT_INVALID);
    }
}

#[test]
fn missing_or_mismatched_host_grant_is_rejected() {
    let dir = tempdir().unwrap();
    let (proposal, preview) = proposal(dir.path(), "", "rules", false, false);
    let mut conn = open_user_db(dir.path()).unwrap();
    store::insert_proposal(&conn, &proposal, &preview.unified_diff).unwrap();
    let approval = receipt(&proposal, "grant-required", RuleProposalDecision::Apply);

    let missing = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Applied,
            event: AUDIT_APPLY,
            now_ms: 1_001,
        },
        || panic!("missing grant must not write"),
        || panic!("missing grant must not compensate"),
    )
    .unwrap_err();
    assert_eq!(missing, ERROR_RECEIPT_INVALID);

    approval_grant::issue(&conn, &approval.receipt_id, false, 1_000).unwrap();
    let mismatched = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Applied,
            event: AUDIT_APPLY,
            now_ms: 1_001,
        },
        || panic!("mismatched grant must not write"),
        || panic!("mismatched grant must not compensate"),
    )
    .unwrap_err();
    assert_eq!(mismatched, ERROR_RECEIPT_INVALID);
}

#[test]
fn expired_host_grant_is_rejected() {
    let dir = tempdir().unwrap();
    let (proposal, preview) = proposal(dir.path(), "", "rules", false, false);
    let mut conn = open_user_db(dir.path()).unwrap();
    store::insert_proposal(&conn, &proposal, &preview.unified_diff).unwrap();
    let approval = receipt(&proposal, "expired-grant", RuleProposalDecision::Apply);
    approval_grant::issue(&conn, &approval.receipt_id, true, 1_000).unwrap();

    let error = store::decide_with_receipt(
        &mut conn,
        &proposal,
        &approval,
        store::DecisionTransition {
            next_status: RuleProposalStatus::Applied,
            event: AUDIT_APPLY,
            now_ms: 121_001,
        },
        || panic!("expired grant must not write"),
        || panic!("expired grant must not compensate"),
    )
    .unwrap_err();
    assert_eq!(error, ERROR_RECEIPT_INVALID);
}

#[test]
fn stale_hash_is_detected_after_preview() {
    let dir = tempdir().unwrap();
    let target = dir.path().join(TARGET_FILE_NAME);
    std::fs::write(&target, "before").unwrap();
    let hash = io::content_hash(b"before");
    assert!(io::current_matches(&target, true, &hash).unwrap());
    std::fs::write(&target, "concurrent edit").unwrap();
    assert!(!io::current_matches(&target, true, &hash).unwrap());
}

#[test]
fn restore_preserves_tracked_and_removes_new_untracked_file() {
    let dir = tempdir().unwrap();
    let tracked = dir.path().join("tracked.md");
    std::fs::write(&tracked, "after").unwrap();
    io::restore(&tracked, true, true, "before").unwrap();
    assert_eq!(std::fs::read_to_string(&tracked).unwrap(), "before");

    let untracked = dir.path().join("untracked.md");
    std::fs::write(&untracked, "after").unwrap();
    io::restore(&untracked, false, false, "").unwrap();
    assert!(!untracked.exists());
}

#[test]
fn target_supports_nested_agents_file() {
    let dir = tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("nested")).unwrap();
    let target = io::validated_relative_target(dir.path(), "nested/AGENTS.md").unwrap();
    assert_eq!(
        target,
        dir.path()
            .canonicalize()
            .unwrap()
            .join("nested")
            .join(TARGET_FILE_NAME)
    );
}

#[cfg(unix)]
#[test]
fn symlink_target_is_rejected() {
    use std::os::unix::fs::symlink;
    let dir = tempdir().unwrap();
    let outside = tempdir().unwrap();
    std::fs::write(outside.path().join("rules.md"), "outside").unwrap();
    symlink(
        outside.path().join("rules.md"),
        dir.path().join(TARGET_FILE_NAME),
    )
    .unwrap();
    assert!(io::validated_relative_target(dir.path(), TARGET_FILE_NAME)
        .unwrap_err()
        .starts_with(ERROR_SCOPE_INVALID));
}

#[cfg(windows)]
#[test]
fn symlink_target_is_rejected_when_supported() {
    use std::os::windows::fs::symlink_file;
    let dir = tempdir().unwrap();
    let outside = tempdir().unwrap();
    std::fs::write(outside.path().join("rules.md"), "outside").unwrap();
    if symlink_file(
        outside.path().join("rules.md"),
        dir.path().join(TARGET_FILE_NAME),
    )
    .is_ok()
    {
        assert!(io::validated_relative_target(dir.path(), TARGET_FILE_NAME)
            .unwrap_err()
            .starts_with(ERROR_SCOPE_INVALID));
    }
}

#[test]
fn structured_logs_do_not_emit_content_diff_or_token_fields() {
    let source = include_str!("../server/routes/rule_proposal.rs");
    for forbidden in [
        "candidate_content = %",
        "before_content = %",
        "after_content = %",
        "unified_diff = %",
        "security_token = %",
        "receipt_id = %",
    ] {
        assert!(!source.contains(forbidden), "log leak pattern: {forbidden}");
    }
}
