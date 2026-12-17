use super::constants::{ERROR_RECEIPT_INVALID, ERROR_RECEIPT_REPLAYED, ERROR_STORAGE_UNAVAILABLE};
use super::types::RuleProposalDecision;
use crate::storage::db::rule_proposal_schema::TABLE_RULE_PROPOSAL_APPROVAL_GRANT;
use rusqlite::{params, Connection, OptionalExtension};

pub const APPROVAL_GRANT_TTL_MS: i64 = 2 * 60 * 1_000;

pub fn issue(
    conn: &Connection,
    approval_id: &str,
    approved: bool,
    issued_at_ms: i64,
) -> Result<(), String> {
    if approval_id.trim().is_empty() {
        return Err(format!("{ERROR_RECEIPT_INVALID}: approval_id required"));
    }
    conn.execute(
        &format!(
            "INSERT INTO {TABLE_RULE_PROPOSAL_APPROVAL_GRANT}
             (approval_id,approved,issued_at_ms,expires_at_ms,consumed_at_ms)
             VALUES (?1,?2,?3,?4,NULL)"
        ),
        params![
            approval_id,
            approved,
            issued_at_ms,
            issued_at_ms + APPROVAL_GRANT_TTL_MS
        ],
    )
    .map_err(db_error)?;
    Ok(())
}

pub fn revoke_unconsumed(conn: &Connection, approval_id: &str) -> Result<(), String> {
    conn.execute(
        &format!(
            "DELETE FROM {TABLE_RULE_PROPOSAL_APPROVAL_GRANT}
             WHERE approval_id=?1 AND consumed_at_ms IS NULL"
        ),
        [approval_id],
    )
    .map_err(db_error)?;
    Ok(())
}

pub fn consume(
    conn: &Connection,
    approval_id: &str,
    decision: &RuleProposalDecision,
    now_ms: i64,
) -> Result<(), String> {
    let expected_approved = !matches!(decision, RuleProposalDecision::Deny);
    let changed = conn
        .execute(
            &format!(
                "UPDATE {TABLE_RULE_PROPOSAL_APPROVAL_GRANT}
                 SET consumed_at_ms=?2
                 WHERE approval_id=?1 AND approved=?3 AND consumed_at_ms IS NULL
                   AND issued_at_ms<=?2 AND expires_at_ms>=?2"
            ),
            params![approval_id, now_ms, expected_approved],
        )
        .map_err(db_error)?;
    if changed == 1 {
        return Ok(());
    }

    let consumed: Option<bool> = conn
        .query_row(
            &format!(
                "SELECT consumed_at_ms IS NOT NULL FROM {TABLE_RULE_PROPOSAL_APPROVAL_GRANT}
                 WHERE approval_id=?1"
            ),
            [approval_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    Err(if consumed == Some(true) {
        ERROR_RECEIPT_REPLAYED.to_string()
    } else {
        ERROR_RECEIPT_INVALID.to_string()
    })
}

fn db_error(error: rusqlite::Error) -> String {
    tracing::error!(error = %error, "rule proposal approval grant database operation failed");
    ERROR_STORAGE_UNAVAILABLE.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::open_user_db;
    use tempfile::tempdir;

    #[test]
    fn revoked_grant_cannot_be_consumed() {
        let dir = tempdir().unwrap();
        let conn = open_user_db(dir.path()).unwrap();
        issue(&conn, "approval-1", true, 1_000).unwrap();
        revoke_unconsumed(&conn, "approval-1").unwrap();
        assert_eq!(
            consume(&conn, "approval-1", &RuleProposalDecision::Apply, 1_001).unwrap_err(),
            ERROR_RECEIPT_INVALID
        );
    }

    #[test]
    fn consumed_grant_rejects_replay() {
        let dir = tempdir().unwrap();
        let conn = open_user_db(dir.path()).unwrap();
        issue(&conn, "approval-2", false, 1_000).unwrap();
        consume(&conn, "approval-2", &RuleProposalDecision::Deny, 1_001).unwrap();
        assert_eq!(
            consume(&conn, "approval-2", &RuleProposalDecision::Deny, 1_002).unwrap_err(),
            ERROR_RECEIPT_REPLAYED
        );
    }
}
