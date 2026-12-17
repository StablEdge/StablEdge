use super::approval_grant;
use super::constants::*;
use super::types::{RuleProposalReceipt, RuleProposalStatus, StoredRuleProposal};
use crate::storage::db::rule_proposal_schema::{
    TABLE_RULE_PROPOSAL, TABLE_RULE_PROPOSAL_AUDIT, TABLE_RULE_PROPOSAL_RECEIPT,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

pub struct DecisionTransition<'a> {
    pub next_status: RuleProposalStatus,
    pub event: &'a str,
    pub now_ms: i64,
}

pub fn insert_proposal(
    conn: &Connection,
    proposal: &StoredRuleProposal,
    unified_diff: &str,
) -> Result<(), String> {
    let transaction = conn.unchecked_transaction().map_err(db_error)?;
    transaction
        .execute(
            &format!(
                "INSERT INTO {TABLE_RULE_PROPOSAL}
                (id,binding_version,workspace_uuid,thread_id,tool_call_id,member_id,member_name,
                 target_path,source_layer,scope_root,target_kind,target_backend,proposal_revision,
                 chain_revision,before_content,after_content,before_hash,after_hash,unified_diff,
                 before_exists,tracked,status,created_at_ms,expires_at_ms)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,
                         ?19,?20,?21,?22,?23,?24)"
            ),
            params![
                proposal.id,
                proposal.binding_version,
                proposal.workspace_uuid,
                proposal.thread_id,
                proposal.tool_call_id,
                proposal.member_id,
                proposal.member_name,
                proposal.target_path,
                proposal.source_layer,
                proposal.scope_root,
                proposal.target_kind,
                proposal.target_backend,
                proposal.proposal_revision,
                proposal.chain_revision,
                proposal.before_content,
                proposal.after_content,
                proposal.before_hash,
                proposal.after_hash,
                unified_diff,
                proposal.before_exists,
                proposal.tracked,
                proposal.status.as_str(),
                proposal.created_at_ms,
                proposal.expires_at_ms,
            ],
        )
        .map_err(db_error)?;
    insert_audit(
        &transaction,
        proposal,
        AUDIT_PREVIEW,
        RESULT_OK,
        None,
        proposal.created_at_ms,
    )?;
    transaction.commit().map_err(db_error)
}

pub fn load_proposal(
    conn: &Connection,
    proposal_id: &str,
) -> Result<Option<StoredRuleProposal>, String> {
    conn.query_row(
        &format!(
            "SELECT id,workspace_uuid,thread_id,tool_call_id,target_path,before_content,
             binding_version,member_id,member_name,source_layer,scope_root,target_kind,target_backend,
             proposal_revision,chain_revision,after_content,before_hash,after_hash,before_exists,
             tracked,status,created_at_ms,expires_at_ms
             FROM {TABLE_RULE_PROPOSAL} WHERE id=?1"
        ),
        [proposal_id],
        row_to_proposal,
    )
    .optional()
    .map_err(db_error)
}

pub fn unified_diff(conn: &Connection, proposal_id: &str) -> Result<Option<String>, String> {
    conn.query_row(
        &format!("SELECT unified_diff FROM {TABLE_RULE_PROPOSAL} WHERE id=?1"),
        [proposal_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(db_error)
}

pub fn decide_with_receipt(
    conn: &mut Connection,
    proposal: &StoredRuleProposal,
    receipt: &RuleProposalReceipt,
    transition: DecisionTransition<'_>,
    operation: impl FnOnce() -> Result<(), String>,
    compensation: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let DecisionTransition {
        next_status,
        event,
        now_ms,
    } = transition;
    let transaction = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    validate_receipt(&transaction, proposal, receipt, now_ms)?;
    approval_grant::consume(&transaction, &receipt.receipt_id, &receipt.decision, now_ms)?;
    transaction
        .execute(
            &format!(
                "INSERT INTO {TABLE_RULE_PROPOSAL_RECEIPT}
                 (receipt_id,proposal_id,workspace_uuid,member_id,target_path,proposal_revision,
                  chain_revision,before_hash,after_hash,thread_id,tool_call_id,decision,issued_at_ms,
                  expires_at_ms,consumed_at_ms)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,NULL)"
            ),
            params![
                receipt.receipt_id,
                receipt.proposal_id,
                receipt.workspace_uuid,
                receipt.member_id,
                receipt.target_path,
                receipt.proposal_revision,
                receipt.chain_revision,
                receipt.before_hash,
                receipt.after_hash,
                receipt.parent_thread_id,
                receipt.tool_call_id,
                receipt.decision.as_str(),
                receipt.issued_at_ms,
                receipt.expires_at_ms,
            ],
        )
        .map_err(|error| {
            if error.to_string().contains("UNIQUE") {
                ERROR_RECEIPT_REPLAYED.to_string()
            } else {
                db_error(error)
            }
        })?;
    if let Err(error) = operation() {
        drop(transaction);
        return recover_failure(conn, proposal, event, now_ms, compensation, &error);
    }
    let finalize = (|| -> Result<(), String> {
        let changed = transaction
            .execute(
                &format!(
                    "UPDATE {TABLE_RULE_PROPOSAL_RECEIPT} SET consumed_at_ms=?2
                 WHERE receipt_id=?1 AND consumed_at_ms IS NULL"
                ),
                params![receipt.receipt_id, now_ms],
            )
            .map_err(db_error)?;
        if changed != 1 {
            return Err(ERROR_RECEIPT_REPLAYED.to_string());
        }
        transaction
            .execute(
                &format!(
                    "UPDATE {TABLE_RULE_PROPOSAL} SET status=?2,decided_at_ms=?3,
                 applied_at_ms=CASE WHEN ?2='{STATUS_APPLIED}' THEN ?3 ELSE applied_at_ms END,
                 reverted_at_ms=CASE WHEN ?2='{STATUS_REVERTED}' THEN ?3 ELSE reverted_at_ms END
                 WHERE id=?1"
                ),
                params![proposal.id, next_status.as_str(), now_ms],
            )
            .map_err(db_error)?;
        insert_audit(
            &transaction,
            proposal,
            event,
            RESULT_OK,
            Some(&receipt.receipt_id),
            now_ms,
        )
    })();
    if let Err(error) = finalize {
        drop(transaction);
        return recover_failure(conn, proposal, event, now_ms, compensation, &error);
    }
    if let Err(error) = transaction.commit().map_err(db_error) {
        return recover_failure(conn, proposal, event, now_ms, compensation, &error);
    }
    Ok(())
}

fn recover_failure(
    conn: &Connection,
    proposal: &StoredRuleProposal,
    event: &str,
    now_ms: i64,
    compensation: impl FnOnce() -> Result<(), String>,
    cause: &str,
) -> Result<(), String> {
    let compensation_result = compensation();
    let _ = mark_failed(conn, proposal, event, now_ms);
    tracing::error!(
        proposal_id = %proposal.id,
        event,
        cause,
        "rule proposal decision failed and compensation was attempted"
    );
    match compensation_result {
        Ok(()) => Err(format!(
            "{ERROR_APPLY_FAILED}: write was reverted; retry after refreshing the proposal"
        )),
        Err(_) => Err(ERROR_APPLY_FAILED.to_string()),
    }
}

pub fn mark_stale(
    conn: &Connection,
    proposal: &StoredRuleProposal,
    now_ms: i64,
) -> Result<(), String> {
    conn.execute(
        &format!("UPDATE {TABLE_RULE_PROPOSAL} SET status=?2,decided_at_ms=?3 WHERE id=?1"),
        params![proposal.id, STATUS_STALE, now_ms],
    )
    .map_err(db_error)?;
    insert_audit(conn, proposal, AUDIT_APPLY, RESULT_STALE, None, now_ms)
}

/// 由受信 Sidecar 在审批等待超时后收敛 pending proposal。该路径不伪造用户
/// deny receipt；状态更新与 timeout audit 在同一 immediate transaction 中提交。
pub fn expire_pending(
    conn: &mut Connection,
    proposal: &StoredRuleProposal,
    now_ms: i64,
) -> Result<(), String> {
    let transaction = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    let changed = transaction
        .execute(
            &format!(
                "UPDATE {TABLE_RULE_PROPOSAL} SET status=?2,decided_at_ms=?3
                 WHERE id=?1 AND status=?4"
            ),
            params![proposal.id, STATUS_EXPIRED, now_ms, STATUS_PENDING],
        )
        .map_err(db_error)?;
    if changed != 1 {
        return Err(ERROR_ALREADY_DECIDED.to_string());
    }
    insert_audit(
        &transaction,
        proposal,
        AUDIT_TIMEOUT,
        RESULT_EXPIRED,
        None,
        now_ms,
    )?;
    transaction.commit().map_err(db_error)
}

pub fn mark_failed(
    conn: &Connection,
    proposal: &StoredRuleProposal,
    event: &str,
    now_ms: i64,
) -> Result<(), String> {
    conn.execute(
        &format!("UPDATE {TABLE_RULE_PROPOSAL} SET status=?2,decided_at_ms=?3 WHERE id=?1"),
        params![proposal.id, STATUS_FAILED, now_ms],
    )
    .map_err(db_error)?;
    insert_audit(conn, proposal, event, RESULT_FAILED, None, now_ms)
}

pub fn update_chain_revision(
    conn: &Connection,
    proposal_id: &str,
    chain_revision: &str,
) -> Result<(), String> {
    let changed = conn
        .execute(
            &format!("UPDATE {TABLE_RULE_PROPOSAL} SET chain_revision=?2 WHERE id=?1"),
            params![proposal_id, chain_revision],
        )
        .map_err(db_error)?;
    if changed != 1 {
        return Err(ERROR_NOT_FOUND.to_string());
    }
    Ok(())
}

fn validate_receipt(
    conn: &Connection,
    proposal: &StoredRuleProposal,
    receipt: &RuleProposalReceipt,
    now_ms: i64,
) -> Result<(), String> {
    let replayed: bool = conn
        .query_row(
            &format!("SELECT COUNT(*) > 0 FROM {TABLE_RULE_PROPOSAL_RECEIPT} WHERE receipt_id=?1"),
            [&receipt.receipt_id],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    if replayed {
        return Err(ERROR_RECEIPT_REPLAYED.to_string());
    }
    if receipt.receipt_id.trim().is_empty()
        || receipt.proposal_id != proposal.id
        || (proposal.binding_version >= 2
            && (receipt.workspace_uuid != proposal.workspace_uuid
                || receipt.member_id != proposal.member_id
                || receipt.target_path != proposal.target_path
                || receipt.proposal_revision != proposal.proposal_revision
                || receipt.chain_revision != proposal.chain_revision))
        || receipt.before_hash != proposal.before_hash
        || receipt.after_hash != proposal.after_hash
        || receipt.parent_thread_id != proposal.thread_id
        || receipt.tool_call_id != proposal.tool_call_id
        || receipt.policy_version != POLICY_VERSION
        || receipt.issued_at_ms > now_ms
        || receipt.expires_at_ms < now_ms
        || receipt.expires_at_ms > proposal.expires_at_ms
    {
        return Err(ERROR_RECEIPT_INVALID.to_string());
    }
    Ok(())
}

fn insert_audit(
    conn: &Connection,
    proposal: &StoredRuleProposal,
    event: &str,
    result: &str,
    receipt_id: Option<&str>,
    occurred_at_ms: i64,
) -> Result<(), String> {
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_RULE_PROPOSAL_AUDIT}
             (proposal_id,event,result,before_hash,after_hash,thread_id,tool_call_id,receipt_id,
              occurred_at_ms,tracked,member_id,target_path,scope_root,proposal_revision)
              VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)"
        ),
        params![
            proposal.id,
            event,
            result,
            proposal.before_hash,
            proposal.after_hash,
            proposal.thread_id,
            proposal.tool_call_id,
            receipt_id,
            occurred_at_ms,
            proposal.tracked,
            proposal.member_id,
            proposal.target_path,
            proposal.scope_root,
            proposal.proposal_revision,
        ],
    )
    .map_err(db_error)?;
    Ok(())
}

fn row_to_proposal(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredRuleProposal> {
    let status: String = row.get(20)?;
    Ok(StoredRuleProposal {
        id: row.get(0)?,
        workspace_uuid: row.get(1)?,
        thread_id: row.get(2)?,
        tool_call_id: row.get(3)?,
        target_path: row.get(4)?,
        before_content: row.get(5)?,
        binding_version: row.get(6)?,
        member_id: row.get(7)?,
        member_name: row.get(8)?,
        source_layer: row.get(9)?,
        scope_root: row.get(10)?,
        target_kind: row.get(11)?,
        target_backend: row.get(12)?,
        proposal_revision: row.get(13)?,
        chain_revision: row.get(14)?,
        after_content: row.get(15)?,
        before_hash: row.get(16)?,
        after_hash: row.get(17)?,
        before_exists: row.get(18)?,
        tracked: row.get(19)?,
        status: RuleProposalStatus::parse(&status).unwrap_or(RuleProposalStatus::Failed),
        created_at_ms: row.get(21)?,
        expires_at_ms: row.get(22)?,
    })
}

fn db_error(error: rusqlite::Error) -> String {
    tracing::error!(error = %error, "rule proposal database operation failed");
    ERROR_STORAGE_UNAVAILABLE.to_string()
}
