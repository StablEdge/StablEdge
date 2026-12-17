//! 当前用户、当前工作区的终端命令历史领域服务。

use super::constants::{
    HISTORY_COMMAND_MAX_CHARS, HISTORY_PRELOAD_LIMIT, HISTORY_QUERY_DEFAULT, HISTORY_QUERY_MAX,
    HISTORY_RETAIN_MAX,
};
use super::types::TerminalOwner;
use crate::security::redaction::redact_sensitive;
use crate::storage::db::open_user_db;
use crate::storage::workspace_ops::active_workspace_row;
use rusqlite::{params, Connection};
use serde::Serialize;
use specta::Type;
use std::collections::HashSet;
use std::path::Path;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum TerminalHistoryError {
    #[error("terminal history requires an active workspace")]
    ActiveWorkspaceMissing,
    #[error("terminal history workspace lookup failed: {0}")]
    Workspace(String),
    #[error("terminal history database operation failed: {0}")]
    Database(#[from] rusqlite::Error),
}

#[derive(Debug, Clone, Serialize, Type)]
pub struct TerminalCommandHistoryRow {
    pub id: String,
    pub shell_id: String,
    pub workspace_uuid: String,
    pub command: String,
    pub cwd: String,
    pub exit_code: Option<i32>,
    pub created_at_ms: i64,
}

pub struct RecordTerminalCommand<'a> {
    pub shell_id: &'a str,
    pub command: &'a str,
    pub cwd: &'a str,
    pub exit_code: Option<i32>,
}

fn active_workspace_uuid(user_root: &Path) -> Result<String, TerminalHistoryError> {
    active_workspace_row(user_root)
        .map_err(TerminalHistoryError::Workspace)?
        .map(|workspace| workspace.uuid)
        .ok_or(TerminalHistoryError::ActiveWorkspaceMissing)
}

fn bounded_command(command: &str) -> Option<String> {
    let command = command.trim();
    if command.is_empty() {
        return None;
    }
    let bounded = command
        .chars()
        .take(HISTORY_COMMAND_MAX_CHARS)
        .collect::<String>();
    Some(redact_sensitive(&bounded))
}

pub fn record(
    user_root: &Path,
    input: RecordTerminalCommand<'_>,
) -> Result<(), TerminalHistoryError> {
    let Some(command) = bounded_command(input.command) else {
        return Ok(());
    };
    let workspace_uuid = active_workspace_uuid(user_root)?;
    let conn = open_user_db(user_root)?;
    conn.execute(
        "INSERT INTO terminal_command_history
         (id, shell_id, workspace_uuid, command, cwd, exit_code, created_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            Uuid::new_v4().to_string(),
            input.shell_id,
            workspace_uuid,
            command,
            input.cwd,
            input.exit_code,
            chrono::Utc::now().timestamp_millis()
        ],
    )?;
    conn.execute(
        "DELETE FROM terminal_command_history
         WHERE workspace_uuid = ?1 AND id IN (
           SELECT id FROM terminal_command_history
           WHERE workspace_uuid = ?1
           ORDER BY created_at_ms DESC
           LIMIT -1 OFFSET ?2
         )",
        params![workspace_uuid, HISTORY_RETAIN_MAX],
    )?;
    Ok(())
}

pub fn list(
    user_root: &Path,
    shell_id: Option<&str>,
    query: Option<&str>,
    limit: Option<u32>,
) -> Result<Vec<TerminalCommandHistoryRow>, TerminalHistoryError> {
    let workspace_uuid = active_workspace_uuid(user_root)?;
    let conn = open_user_db(user_root)?;
    let fetch_limit = limit
        .unwrap_or(HISTORY_QUERY_DEFAULT)
        .clamp(1, HISTORY_QUERY_MAX) as i64;
    let normalized_query = query.unwrap_or_default().to_lowercase();
    let mut statement = conn.prepare(
        "SELECT id, shell_id, workspace_uuid, command, cwd, exit_code, created_at_ms
         FROM terminal_command_history
         WHERE workspace_uuid = ?1 AND (?2 IS NULL OR shell_id = ?2)
           AND (?3 = '' OR instr(lower(command), ?3) > 0)
         ORDER BY created_at_ms DESC
         LIMIT ?4",
    )?;
    let rows = statement.query_map(
        params![workspace_uuid, shell_id, normalized_query, fetch_limit],
        map_row,
    )?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(TerminalHistoryError::from)
}

pub fn clear(user_root: &Path, shell_id: Option<&str>) -> Result<(), TerminalHistoryError> {
    let workspace_uuid = active_workspace_uuid(user_root)?;
    let conn = open_user_db(user_root)?;
    match shell_id {
        Some(shell_id) => conn.execute(
            "DELETE FROM terminal_command_history
             WHERE workspace_uuid = ?1 AND shell_id = ?2",
            params![workspace_uuid, shell_id],
        )?,
        None => conn.execute(
            "DELETE FROM terminal_command_history WHERE workspace_uuid = ?1",
            params![workspace_uuid],
        )?,
    };
    Ok(())
}

pub fn recent_commands(user_root: &Path, limit: u32) -> Result<Vec<String>, TerminalHistoryError> {
    let workspace_uuid = active_workspace_uuid(user_root)?;
    let conn = open_user_db(user_root)?;
    recent_commands_for_workspace(&conn, &workspace_uuid, limit)
}

pub(crate) fn preload_for_owner(user_root: &Path, owner: TerminalOwner) -> Vec<String> {
    if owner != TerminalOwner::User {
        return Vec::new();
    }
    match recent_commands(user_root, HISTORY_PRELOAD_LIMIT) {
        Ok(commands) => commands,
        Err(error) => {
            tracing::warn!(error = %error, "terminal history preload skipped");
            Vec::new()
        }
    }
}

fn recent_commands_for_workspace(
    conn: &Connection,
    workspace_uuid: &str,
    limit: u32,
) -> Result<Vec<String>, TerminalHistoryError> {
    let mut statement = conn.prepare(
        "SELECT command FROM terminal_command_history
         WHERE workspace_uuid = ?1
         ORDER BY created_at_ms DESC
         LIMIT ?2",
    )?;
    let commands = statement.query_map(params![workspace_uuid, i64::from(limit)], |row| {
        row.get::<_, String>(0)
    })?;
    let mut seen = HashSet::new();
    let mut recent = Vec::new();
    for command in commands {
        let command = command?;
        if seen.insert(command.clone()) {
            recent.push(command);
        }
    }
    recent.reverse();
    Ok(recent)
}

fn map_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<TerminalCommandHistoryRow> {
    Ok(TerminalCommandHistoryRow {
        id: row.get(0)?,
        shell_id: row.get(1)?,
        workspace_uuid: row.get(2)?,
        command: row.get(3)?,
        cwd: row.get(4)?,
        exit_code: row.get(5)?,
        created_at_ms: row.get(6)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::db::{
        runtime_set, workspace_upsert, WorkspaceRow, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID,
    };
    use crate::terminal::constants::HISTORY_PRELOAD_LIMIT;

    #[test]
    fn commands_are_bounded_and_redacted() {
        let redacted = bounded_command(
            "curl -H 'Authorization: Bearer abcdefghijklmnop' https://example.test",
        )
        .expect("command");
        assert!(!redacted.contains("abcdefghijklmnop"));
        assert!(bounded_command("   ").is_none());
    }

    #[test]
    fn recent_commands_are_deduplicated_and_returned_oldest_first() {
        let conn = Connection::open_in_memory().expect("db");
        conn.execute_batch(
            "CREATE TABLE terminal_command_history (
                id TEXT PRIMARY KEY, shell_id TEXT NOT NULL, workspace_uuid TEXT NOT NULL,
                command TEXT NOT NULL, cwd TEXT NOT NULL, exit_code INTEGER,
                created_at_ms INTEGER NOT NULL
            );
            INSERT INTO terminal_command_history VALUES
              ('1', 's', 'w', 'git status', '.', 0, 1),
              ('2', 's', 'w', 'npm test', '.', 0, 2),
              ('3', 's', 'w', 'git status', '.', 0, 3);",
        )
        .expect("schema");
        let commands = recent_commands_for_workspace(&conn, "w", 50).expect("history");
        assert_eq!(commands, vec!["npm test", "git status"]);
    }

    #[test]
    fn record_and_list_are_scoped_to_the_active_workspace() {
        let dir = tempfile::tempdir().expect("user root");
        let conn = open_user_db(dir.path()).expect("user db");
        workspace_upsert(
            &conn,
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
        .expect("workspace");
        runtime_set(&conn, RUNTIME_KEY_ACTIVE_WORKSPACE_UUID, "workspace-1").expect("active");
        drop(conn);

        record(
            dir.path(),
            RecordTerminalCommand {
                shell_id: "shell-1",
                command: "git status",
                cwd: "D:\\workspace",
                exit_code: Some(0),
            },
        )
        .expect("record");
        let rows = list(dir.path(), None, Some("status"), Some(10)).expect("list");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].workspace_uuid, "workspace-1");
        assert_eq!(
            recent_commands(dir.path(), HISTORY_PRELOAD_LIMIT).expect("preload"),
            vec!["git status"]
        );
    }
}
