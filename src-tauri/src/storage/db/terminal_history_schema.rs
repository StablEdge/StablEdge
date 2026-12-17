//! `user.db` v35：工作区终端命令历史。

use super::migration::write_schema_version;
use rusqlite::{params, Connection};
use std::path::Path;

pub(crate) const TABLE_TERMINAL_COMMAND_HISTORY: &str = "terminal_command_history";
pub(crate) const INDEX_TERMINAL_HISTORY_SHELL_TIME: &str = "idx_terminal_history_shell_time";
pub(crate) const INDEX_TERMINAL_HISTORY_WORKSPACE_TIME: &str =
    "idx_terminal_history_workspace_time";
const LEGACY_TERMINAL_HISTORY_DB_FILE: &str = "terminal_history.db";

const MIGRATE_V34_TO_V35: &str = r"
CREATE TABLE IF NOT EXISTS terminal_command_history (
    id              TEXT PRIMARY KEY,
    shell_id        TEXT NOT NULL,
    workspace_uuid  TEXT NOT NULL,
    command         TEXT NOT NULL,
    cwd             TEXT NOT NULL,
    exit_code       INTEGER,
    created_at_ms   INTEGER NOT NULL,
    FOREIGN KEY (workspace_uuid) REFERENCES workspace(uuid) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_terminal_history_shell_time
ON terminal_command_history(shell_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_terminal_history_workspace_time
ON terminal_command_history(workspace_uuid, created_at_ms DESC);
";

pub(crate) fn migrate_v34_to_v35(conn: &Connection) -> rusqlite::Result<()> {
    let transaction = conn.unchecked_transaction()?;
    transaction.execute_batch(MIGRATE_V34_TO_V35)?;
    write_schema_version(&transaction, 35)?;
    transaction.commit()
}

/// 将早期开发版的独立数据库收口进 `user.db`。无工作区归属的旧行无法安全映射，
/// 随旧文件清理；已迁入的数据以主键去重，重复启动不会重复写入。
pub(crate) fn import_legacy_database(
    user_root: &Path,
    target: &Connection,
) -> rusqlite::Result<()> {
    let legacy_path = user_root.join(LEGACY_TERMINAL_HISTORY_DB_FILE);
    if !legacy_path.is_file() {
        return Ok(());
    }
    let source = Connection::open(&legacy_path)?;
    let has_workspace_uuid: bool = source.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info('terminal_command_history')
         WHERE name = 'workspace_uuid'",
        [],
        |row| row.get(0),
    )?;
    if !has_workspace_uuid {
        return Ok(());
    }
    let mut statement = source.prepare(
        "SELECT id, shell_id, workspace_uuid, command, cwd, exit_code, created_at_ms
         FROM terminal_command_history WHERE workspace_uuid IS NOT NULL",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, Option<i32>>(5)?,
            row.get::<_, i64>(6)?,
        ))
    })?;
    let transaction = target.unchecked_transaction()?;
    for row in rows {
        let (id, shell_id, workspace_uuid, command, cwd, exit_code, created_at_ms) = row?;
        transaction.execute(
            "INSERT OR IGNORE INTO terminal_command_history
             (id, shell_id, workspace_uuid, command, cwd, exit_code, created_at_ms)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
             WHERE EXISTS (SELECT 1 FROM workspace WHERE uuid = ?3)",
            params![
                id,
                shell_id,
                workspace_uuid,
                command,
                cwd,
                exit_code,
                created_at_ms
            ],
        )?;
    }
    transaction.commit()?;
    drop(statement);
    drop(source);
    if let Err(error) = std::fs::remove_file(&legacy_path) {
        tracing::warn!(path = %legacy_path.display(), %error, "legacy terminal history cleanup deferred");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::{open_user_db, workspace_upsert, WorkspaceRow};

    #[test]
    fn imports_scoped_legacy_rows_once() {
        let dir = tempfile::tempdir().unwrap();
        let target = open_user_db(dir.path()).unwrap();
        workspace_upsert(
            &target,
            &WorkspaceRow {
                uuid: "workspace-1".into(),
                path: dir.path().join("workspace"),
                name: "workspace".into(),
                created_at: "1".into(),
                last_opened_at: "1".into(),
                is_pinned: false,
                kind: "local".into(),
                ssh_profile_id: None,
                sort_order: None,
                archived_at: None,
            },
        )
        .unwrap();
        drop(target);

        let legacy_path = dir.path().join(LEGACY_TERMINAL_HISTORY_DB_FILE);
        let legacy = Connection::open(&legacy_path).unwrap();
        legacy
            .execute_batch(
                "CREATE TABLE terminal_command_history (
                    id TEXT PRIMARY KEY, shell_id TEXT NOT NULL, workspace_uuid TEXT,
                    command TEXT NOT NULL, cwd TEXT NOT NULL, exit_code INTEGER,
                    created_at_ms INTEGER NOT NULL
                 );
                 INSERT INTO terminal_command_history VALUES
                   ('legacy-1', 'shell', 'workspace-1', 'git status', '.', 0, 1);",
            )
            .unwrap();
        drop(legacy);

        let target = open_user_db(dir.path()).unwrap();
        let imported: i64 = target
            .query_row(
                "SELECT COUNT(*) FROM terminal_command_history WHERE id = 'legacy-1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(imported, 1);
        assert!(!legacy_path.exists());
    }
}
