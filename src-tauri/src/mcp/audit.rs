//! `mcp_audit`（§14.3）：只存参数的 SHA-256 与大小，不存参数和结果原文。
//! 保留 30 天 / 10,000 条，每次写入后顺手清理。

use super::codes::McpResult;
use super::constants::{AUDIT_MAX_ROWS, AUDIT_RETENTION_DAYS, MS_PER_DAY};
use super::types::McpCallAudit;
use rusqlite::{params, Connection};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditEntry {
    pub at_ms: i64,
    pub server_id: String,
    pub tool: String,
    pub thread_id: Option<String>,
    pub call_id: Option<String>,
    pub args_sha256: String,
    pub args_bytes: i64,
    pub result_bytes: i64,
    pub duration_ms: i64,
    pub approval: String,
    pub approval_source: String,
    pub error_code: Option<String>,
}

pub fn record(conn: &Connection, entry: &AuditEntry) -> McpResult<()> {
    conn.execute(
        "INSERT INTO mcp_audit (at_ms, server_id, tool, thread_id, call_id, args_sha256, args_bytes,
             result_bytes, duration_ms, approval, approval_source, error_code)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        params![
            entry.at_ms,
            entry.server_id,
            entry.tool,
            entry.thread_id,
            entry.call_id,
            entry.args_sha256,
            entry.args_bytes,
            entry.result_bytes,
            entry.duration_ms,
            entry.approval,
            entry.approval_source,
            entry.error_code,
        ],
    )?;
    prune(conn, entry.at_ms)?;
    Ok(())
}

pub fn prune(conn: &Connection, now_ms: i64) -> McpResult<usize> {
    let cutoff = now_ms - AUDIT_RETENTION_DAYS * MS_PER_DAY;
    let old = conn.execute("DELETE FROM mcp_audit WHERE at_ms < ?1", params![cutoff])?;
    let excess = conn.execute(
        "DELETE FROM mcp_audit WHERE id NOT IN (SELECT id FROM mcp_audit ORDER BY id DESC LIMIT ?1)",
        params![AUDIT_MAX_ROWS],
    )?;
    Ok(old + excess)
}

pub fn recent(conn: &Connection, server_id: &str, limit: u32) -> McpResult<Vec<McpCallAudit>> {
    let mut statement = conn.prepare(
        "SELECT at_ms, tool, duration_ms, result_bytes, approval, error_code FROM mcp_audit
         WHERE server_id = ?1 ORDER BY id DESC LIMIT ?2",
    )?;
    let rows = statement.query_map(params![server_id, limit], |row| {
        Ok(McpCallAudit {
            at_ms: row.get(0)?,
            tool: row.get(1)?,
            duration_ms: row.get(2)?,
            result_bytes: row.get(3)?,
            approval: row.get(4)?,
            error_code: row.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(at_ms: i64) -> AuditEntry {
        AuditEntry {
            at_ms,
            server_id: "s".into(),
            tool: "t".into(),
            thread_id: None,
            call_id: Some("c".into()),
            args_sha256: "h".into(),
            args_bytes: 2,
            result_bytes: 3,
            duration_ms: 4,
            approval: "approved".into(),
            approval_source: "rule".into(),
            error_code: None,
        }
    }

    #[test]
    fn retention_by_age() {
        let conn = Connection::open_in_memory().unwrap();
        crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
        record(&conn, &entry(0)).unwrap();
        let later = AUDIT_RETENTION_DAYS * MS_PER_DAY + 1;
        record(&conn, &entry(later)).unwrap();
        let rows = recent(&conn, "s", 10).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].at_ms, later);
    }
}
