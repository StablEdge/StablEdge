//! 信任层（§10.1–§10.3）：信任记录绑定启动指纹；指纹变化即回到「待信任」，
//! 原有「始终允许」规则保留但暂停，重新确认后恢复。

use super::codes::McpResult;
use rusqlite::{params, Connection, OptionalExtension};

/// 已确认的指纹；没有记录返回 `None`。
pub fn trusted_fingerprint(conn: &Connection, server_id: &str) -> McpResult<Option<String>> {
    Ok(conn
        .query_row(
            "SELECT fingerprint FROM mcp_trust WHERE server_id = ?1",
            params![server_id],
            |row| row.get(0),
        )
        .optional()?)
}

/// 当前指纹是否已被确认。
pub fn is_trusted(conn: &Connection, server_id: &str, current: Option<&str>) -> McpResult<bool> {
    let Some(current) = current else {
        return Ok(false);
    };
    Ok(trusted_fingerprint(conn, server_id)?.as_deref() == Some(current))
}

/// 用户在确认卡点「启用」：记录指纹，并恢复因指纹变化暂停的规则。
pub fn trust(
    conn: &mut Connection,
    server_id: &str,
    fingerprint: &str,
    project_id: Option<&str>,
    now_ms: i64,
) -> McpResult<()> {
    let tx = conn.transaction()?;
    tx.execute(
        "INSERT INTO mcp_trust (server_id, fingerprint, project_id, trusted_at_ms)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(server_id) DO UPDATE SET fingerprint = excluded.fingerprint,
             project_id = excluded.project_id, trusted_at_ms = excluded.trusted_at_ms",
        params![server_id, fingerprint, project_id, now_ms],
    )?;
    tx.execute(
        "UPDATE mcp_approval_rule SET paused = 0 WHERE server_id = ?1 AND paused = 1",
        params![server_id],
    )?;
    tx.commit()?;
    Ok(())
}

/// 撤销信任：服务器回到「待信任」，规则暂停（不删）。
pub fn revoke(conn: &mut Connection, server_id: &str) -> McpResult<bool> {
    let tx = conn.transaction()?;
    let removed = tx.execute(
        "DELETE FROM mcp_trust WHERE server_id = ?1",
        params![server_id],
    )?;
    tx.execute(
        "UPDATE mcp_approval_rule SET paused = 1 WHERE server_id = ?1",
        params![server_id],
    )?;
    tx.commit()?;
    Ok(removed > 0)
}

/// 指纹变化时调用：规则暂停，信任记录保留（用于显示「上次确认的是什么」）。
pub fn on_fingerprint_changed(conn: &Connection, server_id: &str) -> McpResult<()> {
    conn.execute(
        "UPDATE mcp_approval_rule SET paused = 1 WHERE server_id = ?1",
        params![server_id],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::storage::db::mcp_schema::create_for_tests(&conn).unwrap();
        conn.execute(
            "INSERT INTO mcp_approval_rule (id, server_id, pattern, kind, paused, created_at_ms)
             VALUES ('r', 's', 'mcp__x__y', 'allow', 0, 0)",
            [],
        )
        .unwrap();
        conn
    }

    fn paused(conn: &Connection) -> bool {
        conn.query_row("SELECT paused FROM mcp_approval_rule", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
            != 0
    }

    #[test]
    fn trust_binds_to_fingerprint() {
        let mut conn = conn();
        assert!(!is_trusted(&conn, "s", Some("fp1")).unwrap());
        trust(&mut conn, "s", "fp1", None, 1).unwrap();
        assert!(is_trusted(&conn, "s", Some("fp1")).unwrap());
        assert!(!is_trusted(&conn, "s", Some("fp2")).unwrap());
        assert!(!is_trusted(&conn, "s", None).unwrap());
        on_fingerprint_changed(&conn, "s").unwrap();
        assert!(paused(&conn));
        trust(&mut conn, "s", "fp2", None, 2).unwrap();
        assert!(!paused(&conn));
        assert!(revoke(&mut conn, "s").unwrap());
        assert!(paused(&conn));
        assert!(!is_trusted(&conn, "s", Some("fp2")).unwrap());
    }
}
