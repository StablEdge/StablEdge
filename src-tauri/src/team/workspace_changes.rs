//! 办公室换项目的记录（`team_workspace_change`）与负责人已知的次数（`team_conversation_seen`）。
//!
//! 群聊按记录画分界线；成员按次数比对自己上次见到的项目；负责人在切换后的第一轮收到一次说明。

use super::codes::*;
use super::conversations::get_conversation;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TeamWorkspaceChange {
    pub thread_id: String,
    /// `None` 表示不绑定项目。
    pub from_uuid: Option<String>,
    pub to_uuid: Option<String>,
    pub changed_at: i64,
}

fn read_change(row: &Row<'_>) -> rusqlite::Result<TeamWorkspaceChange> {
    Ok(TeamWorkspaceChange {
        thread_id: row.get(0)?,
        from_uuid: row.get(1)?,
        to_uuid: row.get(2)?,
        changed_at: row.get(3)?,
    })
}

pub fn record_change(
    conn: &Connection,
    thread_id: &str,
    from_uuid: Option<&str>,
    to_uuid: Option<&str>,
    now: i64,
) -> Result<TeamWorkspaceChange, TeamError> {
    if get_conversation(conn, thread_id)?.is_none() {
        return Err(TeamError::new(
            TEAM_CONVERSATION_NOT_FOUND,
            "这条对话不属于任何团队",
        ));
    }
    conn.execute(
        "INSERT INTO team_workspace_change (thread_id, from_uuid, to_uuid, changed_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![thread_id, from_uuid, to_uuid, now],
    )?;
    Ok(TeamWorkspaceChange {
        thread_id: thread_id.to_owned(),
        from_uuid: from_uuid.map(str::to_owned),
        to_uuid: to_uuid.map(str::to_owned),
        changed_at: now,
    })
}

/// 按时间先后。
pub fn list_changes(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Vec<TeamWorkspaceChange>> {
    let mut stmt = conn.prepare(
        "SELECT thread_id, from_uuid, to_uuid, changed_at FROM team_workspace_change
         WHERE thread_id = ?1 ORDER BY changed_at, rowid",
    )?;
    let rows = stmt.query_map([thread_id], read_change)?;
    rows.collect()
}

pub fn change_count(conn: &Connection, thread_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM team_workspace_change WHERE thread_id = ?1",
        [thread_id],
        |row| row.get(0),
    )
}

/// 本轮的切换次数，以及负责人是否还没被告知过最新的切换；告知后记下，下一轮不再提。
pub fn take_lead_notice(conn: &Connection, thread_id: &str) -> rusqlite::Result<(i64, bool)> {
    let epoch = change_count(conn, thread_id)?;
    let seen: i64 = conn
        .query_row(
            "SELECT workspace_epoch FROM team_conversation_seen WHERE thread_id = ?1",
            [thread_id],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or(0);
    if epoch != seen {
        conn.execute(
            "INSERT INTO team_conversation_seen (thread_id, workspace_epoch) VALUES (?1, ?2)
             ON CONFLICT (thread_id) DO UPDATE SET workspace_epoch = excluded.workspace_epoch",
            params![thread_id, epoch],
        )?;
    }
    Ok((epoch, epoch > seen))
}
