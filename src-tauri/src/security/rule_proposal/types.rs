use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuleProposalStatus {
    Pending,
    Applied,
    Denied,
    Expired,
    Stale,
    Reverted,
    Failed,
}

impl RuleProposalStatus {
    pub fn as_str(&self) -> &'static str {
        use super::constants::*;
        match self {
            Self::Pending => STATUS_PENDING,
            Self::Applied => STATUS_APPLIED,
            Self::Denied => STATUS_DENIED,
            Self::Expired => STATUS_EXPIRED,
            Self::Stale => STATUS_STALE,
            Self::Reverted => STATUS_REVERTED,
            Self::Failed => STATUS_FAILED,
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        use super::constants::*;
        Some(match value {
            STATUS_PENDING => Self::Pending,
            STATUS_APPLIED => Self::Applied,
            STATUS_DENIED => Self::Denied,
            STATUS_EXPIRED => Self::Expired,
            STATUS_STALE => Self::Stale,
            STATUS_REVERTED => Self::Reverted,
            STATUS_FAILED => Self::Failed,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuleProposalDecision {
    Apply,
    Deny,
    Revert,
}

impl RuleProposalDecision {
    pub fn as_str(&self) -> &'static str {
        use super::constants::*;
        match self {
            Self::Apply => DECISION_APPLY,
            Self::Deny => DECISION_DENY,
            Self::Revert => DECISION_REVERT,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct RuleProposalInheritedRule {
    pub relative_path: String,
    pub source_kind: String,
    pub scope_root: String,
    pub content_hash: String,
    pub deprecated_source: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuleProposalPreview {
    pub proposal_id: String,
    pub status: RuleProposalStatus,
    pub workspace_uuid: String,
    pub member_id: String,
    pub member_name: String,
    pub target_path: String,
    pub source_layer: String,
    pub scope_root: String,
    pub target_kind: String,
    pub target_backend: String,
    pub before_exists: bool,
    pub before_hash: String,
    pub after_hash: String,
    pub proposal_revision: String,
    pub chain_revision: String,
    pub unified_diff: String,
    pub tracked: bool,
    pub inherited_rules: Vec<RuleProposalInheritedRule>,
    pub override_impact: bool,
    pub replaces_legacy: Vec<String>,
    pub created_at_ms: i64,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RuleProposalReceipt {
    pub receipt_id: String,
    pub proposal_id: String,
    pub workspace_uuid: String,
    pub member_id: String,
    pub target_path: String,
    pub proposal_revision: String,
    pub chain_revision: String,
    pub before_hash: String,
    pub after_hash: String,
    pub parent_thread_id: String,
    pub tool_call_id: String,
    pub decision: RuleProposalDecision,
    pub issued_at_ms: i64,
    pub expires_at_ms: i64,
    pub policy_version: u32,
}

#[derive(Debug, Clone)]
pub struct StoredRuleProposal {
    pub id: String,
    pub binding_version: u32,
    pub workspace_uuid: String,
    pub thread_id: String,
    pub tool_call_id: String,
    pub member_id: String,
    pub member_name: String,
    pub target_path: String,
    pub source_layer: String,
    pub scope_root: String,
    pub target_kind: String,
    pub target_backend: String,
    pub proposal_revision: String,
    pub chain_revision: String,
    pub before_content: String,
    pub after_content: String,
    pub before_hash: String,
    pub after_hash: String,
    pub before_exists: bool,
    pub tracked: bool,
    pub status: RuleProposalStatus,
    pub created_at_ms: i64,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuleProposalDecisionResult {
    pub proposal_id: String,
    pub status: RuleProposalStatus,
    pub workspace_uuid: String,
    pub member_id: String,
    pub target_path: String,
    pub scope_root: String,
    pub target_backend: String,
    pub proposal_revision: String,
    pub chain_revision: String,
    pub before_hash: String,
    pub after_hash: String,
}
