//! `/secure/rule-proposal/*`：AGENTS.md 唯一写通道。

use super::super::{auth, SecurityState};
use crate::security::error::SecurityError;
use crate::security::rule_proposal::constants::*;
use crate::security::rule_proposal::types::{
    RuleProposalDecision, RuleProposalDecisionResult, RuleProposalPreview, RuleProposalReceipt,
    RuleProposalStatus,
};
use crate::security::rule_proposal::{self, store};
use crate::storage::db::open_user_db;
use axum::http::HeaderMap;
use axum::{extract::State, Json};
use serde::Deserialize;

mod decision;
mod scope;
use scope::{proposal_scope, ProposalScope};

#[derive(Deserialize)]
pub(crate) struct PreviewRequest {
    thread_id: String,
    tool_call_id: String,
    #[serde(default)]
    member_id: Option<String>,
    #[serde(default = "default_target_path")]
    target_path: String,
    candidate_content: String,
}

fn default_target_path() -> String {
    TARGET_FILE_NAME.to_string()
}

#[derive(Deserialize)]
pub(crate) struct InspectRequest {
    proposal_id: String,
    thread_id: String,
}

#[derive(Deserialize)]
pub(crate) struct DecideRequest {
    proposal_id: String,
    thread_id: String,
    decision: RuleProposalDecision,
    receipt: RuleProposalReceipt,
}

#[derive(Deserialize)]
pub(crate) struct TimeoutRequest {
    proposal_id: String,
    thread_id: String,
    tool_call_id: String,
}

pub(crate) async fn preview(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<PreviewRequest>,
) -> Result<Json<RuleProposalPreview>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let started = std::time::Instant::now();
    let scope = proposal_scope(
        &state,
        &request.thread_id,
        request.member_id.as_deref(),
        &request.target_path,
    )
    .await
    .map_err(validation)?;
    let (before_exists, before_content) = scope::read_target(&state, &scope)
        .await
        .map_err(validation)?;
    let tracked = scope::tracked_state(&state, &scope, before_exists).await;
    let now_ms = rule_proposal::now_ms();
    let (proposal, preview) = rule_proposal::build_proposal(rule_proposal::RuleProposalDraft {
        workspace_uuid: scope.workspace_uuid,
        thread_id: request.thread_id,
        tool_call_id: request.tool_call_id,
        member_id: scope.member_id,
        member_name: scope.member_name,
        target_path: scope.target_path,
        scope_root: scope.scope_root,
        target_kind: scope.target_kind,
        target_backend: scope.target_backend,
        chain_revision: scope.chain_revision,
        before_content,
        after_content: request.candidate_content,
        before_exists,
        tracked,
        inherited_rules: scope.inherited_rules,
        override_impact: scope.override_impact,
        replaces_legacy: scope.replaces_legacy,
        now_ms,
    })
    .map_err(validation)?;
    let user_root = state.user_root();
    let stored = proposal.clone();
    let diff = preview.unified_diff.clone();
    tokio::task::spawn_blocking(move || {
        let conn = open_rule_proposal_db(&user_root)?;
        store::insert_proposal(&conn, &stored, &diff)
    })
    .await
    .map_err(task_error)?
    .map_err(validation)?;
    tracing::info!(
        event = AUDIT_PREVIEW,
        proposal_id = %proposal.id,
        thread_id = %proposal.thread_id,
        workspace_uuid = %proposal.workspace_uuid,
        tool_call_id = %proposal.tool_call_id,
        before_hash = %proposal.before_hash,
        after_hash = %proposal.after_hash,
        elapsed_ms = started.elapsed().as_millis(),
        "rule proposal preview"
    );
    Ok(Json(preview))
}

pub(crate) async fn inspect(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<InspectRequest>,
) -> Result<Json<RuleProposalPreview>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let user_root = state.user_root();
    let proposal_id = request.proposal_id;
    let (proposal, diff) = tokio::task::spawn_blocking(move || {
        let conn = open_rule_proposal_db(&user_root)?;
        let proposal = store::load_proposal(&conn, &proposal_id)?
            .ok_or_else(|| ERROR_NOT_FOUND.to_string())?;
        let diff =
            store::unified_diff(&conn, &proposal_id)?.ok_or_else(|| ERROR_NOT_FOUND.to_string())?;
        Ok::<_, String>((proposal, diff))
    })
    .await
    .map_err(task_error)?
    .map_err(validation)?;
    if proposal.thread_id != request.thread_id {
        return Err(validation(ERROR_SCOPE_INVALID.to_string()));
    }
    let scope = proposal_scope(
        &state,
        &request.thread_id,
        (!proposal.member_id.is_empty()).then_some(proposal.member_id.as_str()),
        &proposal.target_path,
    )
    .await
    .map_err(validation)?;
    validate_scope_binding(&proposal, &scope)?;
    Ok(Json(preview_from_stored(&proposal, diff, &scope)))
}

/// 审批等待超时由受信 Sidecar 显式收敛，不借用用户 deny/grant 语义。
pub(crate) async fn timeout(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<TimeoutRequest>,
) -> Result<Json<RuleProposalDecisionResult>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let user_root = state.user_root();
    let now_ms = rule_proposal::now_ms();
    let lookup_root = user_root.clone();
    let lookup_id = request.proposal_id;
    let proposal = tokio::task::spawn_blocking(move || {
        let conn = open_rule_proposal_db(&lookup_root)?;
        store::load_proposal(&conn, &lookup_id)?.ok_or_else(|| ERROR_NOT_FOUND.to_string())
    })
    .await
    .map_err(task_error)?
    .map_err(validation)?;
    if proposal.thread_id != request.thread_id || proposal.tool_call_id != request.tool_call_id {
        return Err(validation(ERROR_SCOPE_INVALID.to_string()));
    }
    match proposal.status {
        RuleProposalStatus::Pending => {
            let stored = proposal.clone();
            tokio::task::spawn_blocking(move || {
                let mut conn = open_rule_proposal_db(&user_root)?;
                store::expire_pending(&mut conn, &stored, now_ms)
            })
            .await
            .map_err(task_error)?
            .map_err(validation)?;
        }
        RuleProposalStatus::Expired => {}
        _ => return Err(validation(ERROR_ALREADY_DECIDED.to_string())),
    }
    tracing::info!(
        event = AUDIT_TIMEOUT,
        proposal_id = %proposal.id,
        thread_id = %proposal.thread_id,
        tool_call_id = %proposal.tool_call_id,
        "rule proposal approval timed out"
    );
    Ok(Json(decision_result(
        proposal,
        RuleProposalStatus::Expired,
        None,
    )))
}

pub(crate) async fn decide(
    State(state): State<SecurityState>,
    headers: HeaderMap,
    Json(request): Json<DecideRequest>,
) -> Result<Json<RuleProposalDecisionResult>, SecurityError> {
    require_sidecar_token(&state, &headers)?;
    let started = std::time::Instant::now();
    let user_root = state.user_root();
    let now_ms = rule_proposal::now_ms();
    let decision = request.decision.clone();
    let log_decision = decision.clone();
    let proposal_id = request.proposal_id;
    let thread_id = request.thread_id;
    let log_thread_id = thread_id.clone();
    let receipt = request.receipt;
    let lookup_root = user_root.clone();
    let lookup_id = proposal_id.clone();
    let proposal = tokio::task::spawn_blocking(move || {
        let conn = open_rule_proposal_db(&lookup_root)?;
        store::load_proposal(&conn, &lookup_id)?.ok_or_else(|| ERROR_NOT_FOUND.to_string())
    })
    .await
    .map_err(task_error)?
    .map_err(validation)?;
    validate_decision_context(&proposal, &thread_id, &decision, now_ms).map_err(validation)?;
    if receipt.decision != decision {
        return Err(validation(ERROR_RECEIPT_INVALID.to_string()));
    }
    let next_status = next_status(&proposal.status, &decision).map_err(validation)?;
    let scope = if matches!(decision, RuleProposalDecision::Deny) {
        None
    } else {
        let resolved = proposal_scope(
            &state,
            &thread_id,
            (!proposal.member_id.is_empty()).then_some(proposal.member_id.as_str()),
            &proposal.target_path,
        )
        .await
        .map_err(validation)?;
        validate_scope_binding(&proposal, &resolved)?;
        if resolved.chain_revision != proposal.chain_revision {
            decision::mark_stale(&user_root, &proposal, now_ms).await?;
            return Err(validation(ERROR_STALE.to_string()));
        }
        let expected_exists =
            matches!(decision, RuleProposalDecision::Revert) || proposal.before_exists;
        let expected_hash = match decision {
            RuleProposalDecision::Apply => &proposal.before_hash,
            RuleProposalDecision::Revert => &proposal.after_hash,
            RuleProposalDecision::Deny => unreachable!(),
        };
        if !decision::current_matches(&state, &resolved, expected_exists, expected_hash)
            .await
            .map_err(validation)?
        {
            decision::mark_stale(&user_root, &proposal, now_ms).await?;
            return Err(validation(ERROR_STALE.to_string()));
        }
        Some(resolved)
    };
    decision::apply_decision(
        &state,
        &user_root,
        &proposal,
        &receipt,
        decision::DecisionTransition {
            decision: &decision,
            next_status: next_status.clone(),
            scope: scope.as_ref(),
            now_ms,
        },
    )
    .await?;
    let chain_revision = if scope.is_some() {
        let committed_scope = scope
            .as_ref()
            .ok_or_else(|| validation(ERROR_SCOPE_INVALID.to_string()))?;
        match proposal_scope(
            &state,
            &thread_id,
            Some(&proposal.member_id),
            &proposal.target_path,
        )
        .await
        {
            Ok(refreshed) => {
                if let Err(error) = decision::update_chain_revision(
                    &user_root,
                    &proposal.id,
                    &refreshed.chain_revision,
                )
                .await
                {
                    decision::compensate_committed_decision(
                        &state,
                        &user_root,
                        &proposal,
                        &decision,
                        committed_scope,
                        now_ms,
                    )
                    .await?;
                    return Err(error);
                }
                refreshed.chain_revision
            }
            Err(error) => {
                decision::compensate_committed_decision(
                    &state,
                    &user_root,
                    &proposal,
                    &decision,
                    committed_scope,
                    now_ms,
                )
                .await?;
                return Err(validation(format!(
                    "{ERROR_APPLY_FAILED}: post-apply chain refresh: {error}"
                )));
            }
        }
    } else {
        proposal.chain_revision.clone()
    };
    let result = decision_result(proposal, next_status, Some(chain_revision));
    tracing::info!(
        event = "rule_proposal_decide",
        proposal_id = %result.proposal_id,
        thread_id = %log_thread_id,
        decision = %log_decision.as_str(),
        status = %result.status.as_str(),
        before_hash = %result.before_hash,
        after_hash = %result.after_hash,
        elapsed_ms = started.elapsed().as_millis(),
        "rule proposal decision"
    );
    Ok(Json(result))
}

fn decision_result(
    proposal: crate::security::rule_proposal::types::StoredRuleProposal,
    status: RuleProposalStatus,
    chain_revision: Option<String>,
) -> RuleProposalDecisionResult {
    RuleProposalDecisionResult {
        proposal_id: proposal.id,
        status,
        workspace_uuid: proposal.workspace_uuid,
        member_id: proposal.member_id,
        target_path: proposal.target_path,
        scope_root: proposal.scope_root,
        target_backend: proposal.target_backend,
        proposal_revision: proposal.proposal_revision,
        chain_revision: chain_revision.unwrap_or(proposal.chain_revision),
        before_hash: proposal.before_hash,
        after_hash: proposal.after_hash,
    }
}

fn validate_decision_context(
    proposal: &crate::security::rule_proposal::types::StoredRuleProposal,
    thread_id: &str,
    decision: &RuleProposalDecision,
    now_ms: i64,
) -> Result<(), String> {
    if proposal.thread_id != thread_id {
        return Err(ERROR_SCOPE_INVALID.to_string());
    }
    if proposal.expires_at_ms < now_ms {
        return Err(ERROR_STALE.to_string());
    }
    let allowed = matches!(
        (&proposal.status, decision),
        (
            RuleProposalStatus::Pending,
            RuleProposalDecision::Apply | RuleProposalDecision::Deny
        ) | (RuleProposalStatus::Applied, RuleProposalDecision::Revert)
    );
    if !allowed {
        return Err(ERROR_ALREADY_DECIDED.to_string());
    }
    if proposal.before_hash == proposal.after_hash
        && matches!(decision, RuleProposalDecision::Apply)
    {
        return Err(format!("{ERROR_APPLY_FAILED}: proposal has no change"));
    }
    Ok(())
}

fn validate_scope_binding(
    proposal: &crate::security::rule_proposal::types::StoredRuleProposal,
    scope: &ProposalScope,
) -> Result<(), SecurityError> {
    if proposal.binding_version < BINDING_VERSION
        || proposal.workspace_uuid != scope.workspace_uuid
        || proposal.member_id != scope.member_id
        || proposal.member_name != scope.member_name
        || proposal.target_path != scope.target_path
        || proposal.scope_root != scope.scope_root
        || proposal.target_kind != scope.target_kind
        || proposal.target_backend != scope.target_backend
    {
        return Err(validation(format!(
            "{ERROR_SCOPE_INVALID}: proposal target binding changed"
        )));
    }
    Ok(())
}

fn preview_from_stored(
    proposal: &crate::security::rule_proposal::types::StoredRuleProposal,
    unified_diff: String,
    scope: &ProposalScope,
) -> RuleProposalPreview {
    RuleProposalPreview {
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
        before_hash: proposal.before_hash.clone(),
        after_hash: proposal.after_hash.clone(),
        proposal_revision: proposal.proposal_revision.clone(),
        chain_revision: proposal.chain_revision.clone(),
        unified_diff,
        tracked: proposal.tracked,
        inherited_rules: scope.inherited_rules.clone(),
        override_impact: scope.override_impact,
        replaces_legacy: scope.replaces_legacy.clone(),
        created_at_ms: proposal.created_at_ms,
        expires_at_ms: proposal.expires_at_ms,
    }
}

fn next_status(
    status: &RuleProposalStatus,
    decision: &RuleProposalDecision,
) -> Result<RuleProposalStatus, String> {
    match (status, decision) {
        (RuleProposalStatus::Pending, RuleProposalDecision::Apply) => {
            Ok(RuleProposalStatus::Applied)
        }
        (RuleProposalStatus::Pending, RuleProposalDecision::Deny) => Ok(RuleProposalStatus::Denied),
        (RuleProposalStatus::Applied, RuleProposalDecision::Revert) => {
            Ok(RuleProposalStatus::Reverted)
        }
        _ => Err(ERROR_ALREADY_DECIDED.to_string()),
    }
}

fn require_sidecar_token(state: &SecurityState, headers: &HeaderMap) -> Result<(), SecurityError> {
    if auth::token_matches(auth::supplied_token(headers), &state.security_token) {
        Ok(())
    } else {
        Err(SecurityError::Unauthorized(
            "rule proposal route requires sidecar token".to_string(),
        ))
    }
}

fn validation(message: String) -> SecurityError {
    SecurityError::Validation(message)
}

pub(super) fn open_rule_proposal_db(
    user_root: &std::path::Path,
) -> Result<rusqlite::Connection, String> {
    open_user_db(user_root).map_err(|error| {
        tracing::error!(error = %error, "open user.db for rule proposal failed");
        ERROR_STORAGE_UNAVAILABLE.to_string()
    })
}

fn task_error(error: tokio::task::JoinError) -> SecurityError {
    tracing::error!(error = %error, "rule proposal blocking task failed");
    SecurityError::SandboxExecution(format!(
        "{ERROR_APPLY_FAILED}: internal task failed; retry the proposal"
    ))
}
