use super::super::super::SecurityState;
use super::scope::{ProposalScope, ProposalTargetLocation};
use crate::security::error::SecurityError;
use crate::security::rule_proposal::constants::*;
use crate::security::rule_proposal::types::{
    RuleProposalDecision, RuleProposalReceipt, RuleProposalStatus, StoredRuleProposal,
};
use crate::security::rule_proposal::{io, remote_io, store};
use std::path::Path;

pub(super) struct DecisionTransition<'a> {
    pub decision: &'a RuleProposalDecision,
    pub next_status: RuleProposalStatus,
    pub scope: Option<&'a ProposalScope>,
    pub now_ms: i64,
}

pub(super) async fn current_matches(
    state: &SecurityState,
    scope: &ProposalScope,
    expected_exists: bool,
    expected_hash: &str,
) -> Result<bool, String> {
    match &scope.location {
        ProposalTargetLocation::Local { target, .. } => {
            io::current_matches(target, expected_exists, expected_hash)
        }
        ProposalTargetLocation::Remote {
            profile_id, target, ..
        } => {
            let sftp = state
                .remote
                .sftp(profile_id)
                .await
                .map_err(|error| format!("{ERROR_SCOPE_INVALID}: remote sftp: {error}"))?;
            remote_io::current_matches(&sftp, target, expected_exists, expected_hash).await
        }
    }
}

pub(super) async fn apply_decision(
    state: &SecurityState,
    user_root: &Path,
    proposal: &StoredRuleProposal,
    receipt: &RuleProposalReceipt,
    transition: DecisionTransition<'_>,
) -> Result<(), SecurityError> {
    let DecisionTransition {
        decision,
        next_status,
        scope,
        now_ms,
    } = transition;
    let event = match decision {
        RuleProposalDecision::Apply => AUDIT_APPLY,
        RuleProposalDecision::Deny => AUDIT_DECISION,
        RuleProposalDecision::Revert => AUDIT_REVERT,
    };
    if matches!(decision, RuleProposalDecision::Deny) {
        return persist_denial(user_root, proposal, receipt, next_status, event, now_ms).await;
    }
    let scope = scope.ok_or_else(|| validation(ERROR_SCOPE_INVALID.to_string()))?;
    match &scope.location {
        ProposalTargetLocation::Local { target, .. } => {
            apply_local(
                user_root,
                proposal,
                receipt,
                decision,
                next_status,
                event,
                now_ms,
                target,
            )
            .await
        }
        ProposalTargetLocation::Remote {
            profile_id, target, ..
        } => {
            apply_remote(
                state,
                user_root,
                proposal,
                receipt,
                decision,
                next_status,
                event,
                now_ms,
                profile_id,
                target,
            )
            .await
        }
    }
}

async fn persist_denial(
    user_root: &Path,
    proposal: &StoredRuleProposal,
    receipt: &RuleProposalReceipt,
    next_status: RuleProposalStatus,
    event: &'static str,
    now_ms: i64,
) -> Result<(), SecurityError> {
    let user_root = user_root.to_path_buf();
    let proposal = proposal.clone();
    let receipt = receipt.clone();
    tokio::task::spawn_blocking(move || {
        let mut conn = super::open_rule_proposal_db(&user_root)?;
        store::decide_with_receipt(
            &mut conn,
            &proposal,
            &receipt,
            store::DecisionTransition {
                next_status,
                event,
                now_ms,
            },
            || Ok(()),
            || Ok(()),
        )
    })
    .await
    .map_err(task_error)?
    .map_err(validation)
}

#[allow(clippy::too_many_arguments)]
async fn apply_local(
    user_root: &Path,
    proposal: &StoredRuleProposal,
    receipt: &RuleProposalReceipt,
    decision: &RuleProposalDecision,
    next_status: RuleProposalStatus,
    event: &'static str,
    now_ms: i64,
    target: &Path,
) -> Result<(), SecurityError> {
    let user_root = user_root.to_path_buf();
    let proposal = proposal.clone();
    let receipt = receipt.clone();
    let operation_decision = decision.clone();
    let compensation_decision = decision.clone();
    let target = target.to_path_buf();
    let operation_target = target.clone();
    tokio::task::spawn_blocking(move || {
        let mut conn = super::open_rule_proposal_db(&user_root)?;
        store::decide_with_receipt(
            &mut conn,
            &proposal,
            &receipt,
            store::DecisionTransition {
                next_status,
                event,
                now_ms,
            },
            || match operation_decision {
                RuleProposalDecision::Apply => {
                    io::atomic_write(&operation_target, &proposal.after_content)
                }
                RuleProposalDecision::Revert => io::restore(
                    &operation_target,
                    proposal.tracked,
                    proposal.before_exists,
                    &proposal.before_content,
                ),
                RuleProposalDecision::Deny => unreachable!(),
            },
            || match compensation_decision {
                RuleProposalDecision::Apply => io::restore(
                    &target,
                    proposal.tracked,
                    proposal.before_exists,
                    &proposal.before_content,
                ),
                RuleProposalDecision::Revert => io::atomic_write(&target, &proposal.after_content),
                RuleProposalDecision::Deny => unreachable!(),
            },
        )
    })
    .await
    .map_err(task_error)?
    .map_err(validation)
}

#[allow(clippy::too_many_arguments)]
async fn apply_remote(
    state: &SecurityState,
    user_root: &Path,
    proposal: &StoredRuleProposal,
    receipt: &RuleProposalReceipt,
    decision: &RuleProposalDecision,
    next_status: RuleProposalStatus,
    event: &'static str,
    now_ms: i64,
    profile_id: &str,
    target: &str,
) -> Result<(), SecurityError> {
    let session =
        state.remote.session(profile_id).await.map_err(|error| {
            validation(format!("{ERROR_APPLY_FAILED}: remote session: {error}"))
        })?;
    let sftp = session
        .sftp()
        .await
        .map_err(|error| validation(format!("{ERROR_APPLY_FAILED}: remote sftp: {error}")))?;
    let user_root = user_root.to_path_buf();
    let stored_proposal = proposal.clone();
    let stored_receipt = receipt.clone();
    let (request_tx, mut request_rx) =
        tokio::sync::mpsc::unbounded_channel::<RemoteDecisionRequest>();
    let (done_tx, mut done_rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("rule-proposal-remote-db".to_string())
        .spawn(move || {
            let operation_tx = request_tx.clone();
            let compensation_tx = request_tx;
            let result = (|| {
                let mut conn = super::open_rule_proposal_db(&user_root)?;
                store::decide_with_receipt(
                    &mut conn,
                    &stored_proposal,
                    &stored_receipt,
                    store::DecisionTransition {
                        next_status,
                        event,
                        now_ms,
                    },
                    || request_remote_phase(&operation_tx, RemoteDecisionPhase::Operation),
                    || request_remote_phase(&compensation_tx, RemoteDecisionPhase::Compensation),
                )
            })();
            let _ = done_tx.send(result);
        })
        .map_err(|error| {
            SecurityError::SandboxExecution(format!(
                "{ERROR_APPLY_FAILED}: DB thread start: {error}"
            ))
        })?;

    loop {
        tokio::select! {
            biased;
            result = &mut done_rx => {
                return result
                    .map_err(|_| validation(format!("{ERROR_APPLY_FAILED}: DB thread stopped")))?
                    .map_err(validation);
            }
            request = request_rx.recv() => {
                let Some(request) = request else {
                    return Err(validation(format!("{ERROR_APPLY_FAILED}: DB request channel closed")));
                };
                let result = execute_remote_phase(
                    request.phase,
                    decision,
                    proposal,
                    &session,
                    &sftp,
                    target,
                ).await;
                let _ = request.response.send(result);
            }
        }
    }
}

#[derive(Clone, Copy)]
enum RemoteDecisionPhase {
    Operation,
    Compensation,
}

struct RemoteDecisionRequest {
    phase: RemoteDecisionPhase,
    response: std::sync::mpsc::SyncSender<Result<(), String>>,
}

fn request_remote_phase(
    sender: &tokio::sync::mpsc::UnboundedSender<RemoteDecisionRequest>,
    phase: RemoteDecisionPhase,
) -> Result<(), String> {
    let (response, receiver) = std::sync::mpsc::sync_channel(1);
    sender
        .send(RemoteDecisionRequest { phase, response })
        .map_err(|_| format!("{ERROR_APPLY_FAILED}: async operation channel closed"))?;
    receiver
        .recv()
        .map_err(|_| format!("{ERROR_APPLY_FAILED}: async operation response closed"))?
}

async fn execute_remote_phase(
    phase: RemoteDecisionPhase,
    decision: &RuleProposalDecision,
    proposal: &StoredRuleProposal,
    session: &crate::remote::connection::RemoteSession,
    sftp: &russh_sftp::client::SftpSession,
    target: &str,
) -> Result<(), String> {
    let apply_forward = matches!(phase, RemoteDecisionPhase::Operation);
    match (decision, apply_forward) {
        (RuleProposalDecision::Apply, true) | (RuleProposalDecision::Revert, false) => {
            remote_io::atomic_write(session, sftp, target, &proposal.after_content).await
        }
        (RuleProposalDecision::Revert, true) | (RuleProposalDecision::Apply, false) => {
            remote_io::restore(
                session,
                sftp,
                target,
                proposal.tracked,
                proposal.before_exists,
                &proposal.before_content,
            )
            .await
        }
        (RuleProposalDecision::Deny, _) => unreachable!(),
    }
}

pub(super) async fn mark_stale(
    user_root: &Path,
    proposal: &StoredRuleProposal,
    now_ms: i64,
) -> Result<(), SecurityError> {
    let user_root = user_root.to_path_buf();
    let proposal = proposal.clone();
    tokio::task::spawn_blocking(move || {
        let conn = super::open_rule_proposal_db(&user_root)?;
        store::mark_stale(&conn, &proposal, now_ms)
    })
    .await
    .map_err(task_error)?
    .map_err(validation)
}

pub(super) async fn update_chain_revision(
    user_root: &Path,
    proposal_id: &str,
    chain_revision: &str,
) -> Result<(), SecurityError> {
    let user_root = user_root.to_path_buf();
    let proposal_id = proposal_id.to_string();
    let chain_revision = chain_revision.to_string();
    tokio::task::spawn_blocking(move || {
        let conn = super::open_rule_proposal_db(&user_root)?;
        store::update_chain_revision(&conn, &proposal_id, &chain_revision)
    })
    .await
    .map_err(task_error)?
    .map_err(validation)
}

pub(super) async fn compensate_committed_decision(
    state: &SecurityState,
    user_root: &Path,
    proposal: &StoredRuleProposal,
    decision: &RuleProposalDecision,
    scope: &ProposalScope,
    now_ms: i64,
) -> Result<(), SecurityError> {
    let restore_result = match &scope.location {
        ProposalTargetLocation::Local { target, .. } => match decision {
            RuleProposalDecision::Apply => io::restore(
                target,
                proposal.tracked,
                proposal.before_exists,
                &proposal.before_content,
            ),
            RuleProposalDecision::Revert => io::atomic_write(target, &proposal.after_content),
            RuleProposalDecision::Deny => Ok(()),
        },
        ProposalTargetLocation::Remote {
            profile_id, target, ..
        } => {
            let session = state.remote.session(profile_id).await.map_err(|error| {
                validation(format!(
                    "{ERROR_APPLY_FAILED}: compensation remote session: {error}"
                ))
            })?;
            let sftp = session.sftp().await.map_err(|error| {
                validation(format!(
                    "{ERROR_APPLY_FAILED}: compensation remote sftp: {error}"
                ))
            })?;
            match decision {
                RuleProposalDecision::Apply => {
                    remote_io::restore(
                        &session,
                        &sftp,
                        target,
                        proposal.tracked,
                        proposal.before_exists,
                        &proposal.before_content,
                    )
                    .await
                }
                RuleProposalDecision::Revert => {
                    remote_io::atomic_write(&session, &sftp, target, &proposal.after_content).await
                }
                RuleProposalDecision::Deny => Ok(()),
            }
        }
    };
    restore_result.map_err(validation)?;
    let user_root = user_root.to_path_buf();
    let proposal = proposal.clone();
    let event = match decision {
        RuleProposalDecision::Apply => AUDIT_APPLY,
        RuleProposalDecision::Revert => AUDIT_REVERT,
        RuleProposalDecision::Deny => AUDIT_DECISION,
    };
    tokio::task::spawn_blocking(move || {
        let conn = super::open_rule_proposal_db(&user_root)?;
        store::mark_failed(&conn, &proposal, event, now_ms)
    })
    .await
    .map_err(task_error)?
    .map_err(validation)
}

fn validation(message: String) -> SecurityError {
    SecurityError::Validation(message)
}

fn task_error(error: tokio::task::JoinError) -> SecurityError {
    SecurityError::SandboxExecution(format!("{ERROR_APPLY_FAILED}: DB task: {error}"))
}
