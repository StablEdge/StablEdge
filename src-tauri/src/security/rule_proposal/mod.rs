//! Host 权威的项目规则提案域。
//!
//! Sidecar 只提交候选正文；目标、scope、hash、diff、CAS、原子写与审计均在 Host。

pub mod approval_grant;
pub mod constants;
pub mod io;
pub mod listing;
pub mod names;
pub mod remote_io;
pub mod store;
pub mod types;

use constants::{ERROR_SCOPE_INVALID, MAX_CONTENT_BYTES, PROPOSAL_TTL_MS, STATUS_PENDING};
use types::{
    RuleProposalInheritedRule, RuleProposalPreview, RuleProposalStatus, StoredRuleProposal,
};

pub struct RuleProposalDraft {
    pub workspace_uuid: String,
    pub thread_id: String,
    pub tool_call_id: String,
    pub member_id: String,
    pub member_name: String,
    pub target_path: String,
    pub scope_root: String,
    pub target_kind: String,
    pub target_backend: String,
    pub chain_revision: String,
    pub before_content: String,
    pub after_content: String,
    pub before_exists: bool,
    pub tracked: bool,
    pub inherited_rules: Vec<RuleProposalInheritedRule>,
    pub override_impact: bool,
    pub replaces_legacy: Vec<String>,
    pub now_ms: i64,
}

pub fn build_proposal(
    draft: RuleProposalDraft,
) -> Result<(StoredRuleProposal, RuleProposalPreview), String> {
    if draft.after_content.len() > MAX_CONTENT_BYTES {
        return Err(format!(
            "{ERROR_SCOPE_INVALID}: candidate exceeds {MAX_CONTENT_BYTES} bytes"
        ));
    }
    if draft.tool_call_id.trim().is_empty() {
        return Err(format!("{ERROR_SCOPE_INVALID}: tool_call_id required"));
    }
    let before_hash = io::content_hash(draft.before_content.as_bytes());
    let after_hash = io::content_hash(draft.after_content.as_bytes());
    let proposal_revision = proposal_revision(
        &draft.workspace_uuid,
        &draft.member_id,
        &draft.target_path,
        &before_hash,
        &after_hash,
        &draft.chain_revision,
    );
    let unified_diff = io::unified_diff(
        &draft.target_path,
        &draft.before_content,
        &draft.after_content,
    );
    let proposal = StoredRuleProposal {
        id: uuid::Uuid::new_v4().to_string(),
        binding_version: constants::BINDING_VERSION,
        workspace_uuid: draft.workspace_uuid,
        thread_id: draft.thread_id,
        tool_call_id: draft.tool_call_id,
        member_id: draft.member_id,
        member_name: draft.member_name,
        target_path: draft.target_path,
        source_layer: constants::SOURCE_LAYER_WORKSPACE.to_string(),
        scope_root: draft.scope_root,
        target_kind: draft.target_kind,
        target_backend: draft.target_backend,
        proposal_revision: proposal_revision.clone(),
        chain_revision: draft.chain_revision,
        before_content: draft.before_content,
        after_content: draft.after_content,
        before_hash: before_hash.clone(),
        after_hash: after_hash.clone(),
        before_exists: draft.before_exists,
        tracked: draft.tracked,
        status: RuleProposalStatus::Pending,
        created_at_ms: draft.now_ms,
        expires_at_ms: draft.now_ms + PROPOSAL_TTL_MS,
    };
    debug_assert_eq!(proposal.status.as_str(), STATUS_PENDING);
    let preview = RuleProposalPreview {
        proposal_id: proposal.id.clone(),
        status: proposal.status.clone(),
        workspace_uuid: proposal.workspace_uuid.clone(),
        member_id: proposal.member_id.clone(),
        member_name: proposal.member_name.clone(),
        target_path: proposal.target_path.clone(),
        source_layer: proposal.source_layer.clone(),
        scope_root: proposal.scope_root.clone(),
        target_kind: proposal.target_kind.clone(),
        target_backend: proposal.target_backend.clone(),
        before_exists: proposal.before_exists,
        before_hash,
        after_hash,
        proposal_revision,
        chain_revision: proposal.chain_revision.clone(),
        unified_diff,
        tracked: draft.tracked,
        inherited_rules: draft.inherited_rules,
        override_impact: draft.override_impact,
        replaces_legacy: draft.replaces_legacy,
        created_at_ms: proposal.created_at_ms,
        expires_at_ms: proposal.expires_at_ms,
    };
    Ok((proposal, preview))
}

fn proposal_revision(
    workspace_uuid: &str,
    member_id: &str,
    target_path: &str,
    before_hash: &str,
    after_hash: &str,
    chain_revision: &str,
) -> String {
    let payload = [
        "stabledge-rule-proposal-v2",
        workspace_uuid,
        member_id,
        target_path,
        before_hash,
        after_hash,
        chain_revision,
        &constants::POLICY_VERSION.to_string(),
    ]
    .join("\0");
    io::content_hash(payload.as_bytes())
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod compensation_tests;
#[cfg(test)]
mod tests;
