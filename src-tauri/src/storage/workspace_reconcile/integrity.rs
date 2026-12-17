//! 工作区 / 对话关系的完整性报告（只读）。从 `workspace_reconcile.rs` 拆出，行为不变。

use super::super::db::open_user_db;
use super::{OrphanThreadInfo, WorkspaceIntegrityReport};
use rusqlite::Connection;
use std::path::Path;

fn count(conn: &Connection, sql: &str) -> Result<u64, String> {
    conn.query_row(sql, [], |row| row.get::<_, u64>(0))
        .map_err(|error| error.to_string())
}

pub fn workspace_integrity_report(user_root: &Path) -> Result<WorkspaceIntegrityReport, String> {
    let conn = open_user_db(user_root).map_err(|error| format!("open user.db: {error}"))?;
    let orphan_threads = {
        let mut statement = conn
            .prepare(
                "SELECT t.id, t.title, t.workspace_uuid, t.updated_at \
                 FROM thread t LEFT JOIN workspace w ON w.uuid=t.workspace_uuid \
                 WHERE t.workspace_uuid IS NOT NULL AND t.workspace_uuid<>'' AND w.uuid IS NULL \
                 ORDER BY t.updated_at DESC, t.id ASC",
            )
            .map_err(|error| format!("prepare orphan threads: {error}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok(OrphanThreadInfo {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    workspace_uuid: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            })
            .map_err(|error| format!("query orphan threads: {error}"))?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| format!("decode orphan threads: {error}"))?;
        rows
    };
    Ok(WorkspaceIntegrityReport {
        orphan_threads,
        workspace_thread_mismatch_count: count(
            &conn,
            "SELECT COUNT(*) FROM (\
               SELECT t.id FROM thread t \
               LEFT JOIN workspace_thread wt \
                 ON wt.thread_id=t.id AND wt.workspace_uuid=t.workspace_uuid \
               WHERE t.workspace_uuid IS NOT NULL AND t.workspace_uuid<>'' AND wt.thread_id IS NULL \
               UNION ALL \
               SELECT wt.thread_id FROM workspace_thread wt \
               LEFT JOIN thread t ON t.id=wt.thread_id \
               WHERE t.id IS NULL OR t.workspace_uuid IS NULL OR t.workspace_uuid<>wt.workspace_uuid\
             )",
        )?,
        dangling_output_count: count(
            &conn,
            "SELECT COUNT(*) FROM output o LEFT JOIN workspace w ON w.uuid=o.workspace_uuid \
             WHERE o.workspace_uuid IS NOT NULL AND o.workspace_uuid<>'' AND w.uuid IS NULL",
        )?,
        dangling_member_count: count(
            &conn,
            "SELECT COUNT(*) FROM workspace_member m \
             LEFT JOIN workspace c ON c.uuid=m.composite_uuid \
             LEFT JOIN workspace w ON w.uuid=m.member_uuid \
             WHERE c.uuid IS NULL OR w.uuid IS NULL",
        )?,
    })
}
