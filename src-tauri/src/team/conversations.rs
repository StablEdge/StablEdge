//! 办公室对话与团队的绑定（`team_conversation`）。

use super::codes::*;
use super::constants::{LIST_LIMIT, THREAD_ID_MAX_CHARS};
use super::model::TeamConversationRecord;
use super::policy::check_id;
use super::teams::get_team;
use rusqlite::{params, Connection, OptionalExtension, Row};

fn read_binding(row: &Row<'_>) -> rusqlite::Result<TeamConversationRecord> {
    Ok(TeamConversationRecord {
        thread_id: row.get(0)?,
        team_id: row.get(1)?,
        created_at: row.get(2)?,
    })
}

fn check_thread_id(thread_id: &str) -> Result<(), TeamError> {
    if thread_id.trim().is_empty() || thread_id.len() > THREAD_ID_MAX_CHARS {
        return Err(TeamError::new(TEAM_INVALID_INPUT, "对话标识无效"));
    }
    Ok(())
}

pub fn get_conversation(
    conn: &Connection,
    thread_id: &str,
) -> rusqlite::Result<Option<TeamConversationRecord>> {
    conn.query_row(
        "SELECT thread_id, team_id, created_at FROM team_conversation WHERE thread_id = ?1",
        [thread_id],
        read_binding,
    )
    .optional()
}

/// 新对话最先。
pub fn list_conversations(conn: &Connection) -> rusqlite::Result<Vec<TeamConversationRecord>> {
    let mut stmt = conn.prepare(
        "SELECT thread_id, team_id, created_at FROM team_conversation
         ORDER BY created_at DESC, thread_id LIMIT ?1",
    )?;
    let rows = stmt.query_map([LIST_LIMIT], read_binding)?;
    rows.collect()
}

/// 把对话绑到团队上。重复绑到同一个团队原样返回；已属于别的团队时不改。
pub fn bind_conversation(
    conn: &Connection,
    thread_id: &str,
    team_id: &str,
    now: i64,
) -> Result<TeamConversationRecord, TeamError> {
    check_thread_id(thread_id)?;
    check_id("团队标识", team_id)?;
    if let Some(existing) = get_conversation(conn, thread_id)? {
        if existing.team_id == team_id {
            return Ok(existing);
        }
        return Err(TeamError::new(
            TEAM_CONVERSATION_CONFLICT,
            "这条对话已经属于别的团队",
        ));
    }
    if get_team(conn, team_id)?.is_none() {
        return Err(TeamError::new(TEAM_NOT_FOUND, "团队不存在"));
    }
    conn.execute(
        "INSERT INTO team_conversation (thread_id, team_id, created_at) VALUES (?1, ?2, ?3)",
        params![thread_id, team_id, now],
    )?;
    get_conversation(conn, thread_id)?
        .ok_or_else(|| TeamError::new(TEAM_STORE_FAILED, "对话绑定写入后读不到"))
}

/// 解除绑定，返回是否真的有这条绑定。
pub fn unbind_conversation(conn: &Connection, thread_id: &str) -> Result<bool, TeamError> {
    check_thread_id(thread_id)?;
    Ok(conn.execute(
        "DELETE FROM team_conversation WHERE thread_id = ?1",
        [thread_id],
    )? > 0)
}

pub fn count_of_team(conn: &Connection, team_id: &str) -> rusqlite::Result<i64> {
    conn.query_row(
        "SELECT COUNT(*) FROM team_conversation WHERE team_id = ?1",
        [team_id],
        |row| row.get(0),
    )
}
