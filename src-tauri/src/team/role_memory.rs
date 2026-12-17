//! 角色自己的长期记忆（`team_role_memory`）。与用户的 `memory_entry`（`user.db`）物理隔开：
//! 团队成员只读写自己角色的这一份，同一角色在不同办公室共用；角色删除时随之删除。

use super::codes::*;
use super::constants::{
    ROLE_MEMORY_MAX_ENTRIES, ROLE_MEMORY_SEARCH_LIMIT_MAX, ROLE_MEMORY_TAGS_MAX,
    ROLE_MEMORY_TAG_MAX_CHARS, ROLE_MEMORY_TEXT_MAX_CHARS,
};
use super::conversations::get_conversation;
use super::store::{from_json, new_id, to_json};
use super::teams::get_team;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoleMemoryEntry {
    pub id: String,
    pub role_id: String,
    pub text: String,
    pub tags: Vec<String>,
    pub revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

const COLUMNS: &str = "id, role_id, text, tags_json, revision, created_at, updated_at";

fn read_entry(row: &Row<'_>) -> rusqlite::Result<RoleMemoryEntry> {
    let tags: String = row.get(3)?;
    Ok(RoleMemoryEntry {
        id: row.get(0)?,
        role_id: row.get(1)?,
        text: row.get(2)?,
        tags: from_json(&tags, 3)?,
        revision: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

/// 角色必须是这条办公室对话所属团队的负责人或成员，sidecar 给错 id 时拒绝。
pub fn check_role_in_thread(
    conn: &Connection,
    thread_id: &str,
    role_id: &str,
) -> Result<(), TeamError> {
    let binding = get_conversation(conn, thread_id)?
        .ok_or_else(|| TeamError::new(TEAM_CONVERSATION_NOT_FOUND, "这条对话不属于任何团队"))?;
    let team = get_team(conn, &binding.team_id)?
        .ok_or_else(|| TeamError::new(TEAM_NOT_FOUND, "团队不存在"))?;
    if team.lead_role_id == role_id || team.member_role_ids.iter().any(|id| id == role_id) {
        Ok(())
    } else {
        Err(TeamError::new(TEAM_ROLE_NOT_IN_TEAM, "角色不在这个团队里"))
    }
}

fn clean_text(text: &str) -> Result<String, TeamError> {
    let text = text.trim();
    if text.is_empty() {
        return Err(TeamError::new(TEAM_INVALID_INPUT, "记忆内容不能为空"));
    }
    if text.chars().count() > ROLE_MEMORY_TEXT_MAX_CHARS {
        return Err(TeamError::new(
            TEAM_TEXT_TOO_LONG,
            format!("单条记忆不能超过 {ROLE_MEMORY_TEXT_MAX_CHARS} 字"),
        ));
    }
    Ok(text.to_owned())
}

fn clean_tags(tags: Vec<String>) -> Result<Vec<String>, TeamError> {
    let mut cleaned: Vec<String> = Vec::new();
    for tag in tags {
        let tag = tag.trim().to_owned();
        if tag.is_empty() || cleaned.contains(&tag) {
            continue;
        }
        if tag.chars().count() > ROLE_MEMORY_TAG_MAX_CHARS {
            return Err(TeamError::new(TEAM_TEXT_TOO_LONG, "标签太长"));
        }
        cleaned.push(tag);
    }
    if cleaned.len() > ROLE_MEMORY_TAGS_MAX {
        return Err(TeamError::new(
            TEAM_INVALID_INPUT,
            format!("标签最多 {ROLE_MEMORY_TAGS_MAX} 个"),
        ));
    }
    Ok(cleaned)
}

/// 按写入时间先后。
pub fn list_role_memory(
    conn: &Connection,
    role_id: &str,
) -> rusqlite::Result<Vec<RoleMemoryEntry>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM team_role_memory WHERE role_id = ?1 ORDER BY created_at, id"
    ))?;
    let rows = stmt.query_map([role_id], read_entry)?;
    rows.collect()
}

pub fn get_role_memory(
    conn: &Connection,
    role_id: &str,
    id: &str,
) -> rusqlite::Result<Option<RoleMemoryEntry>> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM team_role_memory WHERE role_id = ?1 AND id = ?2"),
        [role_id, id],
        read_entry,
    )
    .optional()
}

/// 关键词按空白拆开，正文或标签里全都出现才算命中；新的在前。
pub fn search_role_memory(
    conn: &Connection,
    role_id: &str,
    query: &str,
    limit: u32,
) -> rusqlite::Result<Vec<RoleMemoryEntry>> {
    let words: Vec<String> = query
        .split_whitespace()
        .map(|word| word.to_lowercase())
        .collect();
    let limit = limit.clamp(1, ROLE_MEMORY_SEARCH_LIMIT_MAX) as usize;
    let mut hits: Vec<RoleMemoryEntry> = list_role_memory(conn, role_id)?
        .into_iter()
        .filter(|entry| {
            let haystack = format!("{}\n{}", entry.text, entry.tags.join(" ")).to_lowercase();
            words.iter().all(|word| haystack.contains(word))
        })
        .collect();
    hits.reverse();
    hits.truncate(limit);
    Ok(hits)
}

pub fn append_role_memory(
    conn: &Connection,
    role_id: &str,
    text: &str,
    tags: Vec<String>,
    now: i64,
) -> Result<RoleMemoryEntry, TeamError> {
    let text = clean_text(text)?;
    let tags = clean_tags(tags)?;
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM team_role_memory WHERE role_id = ?1",
        [role_id],
        |row| row.get(0),
    )?;
    if count >= ROLE_MEMORY_MAX_ENTRIES {
        return Err(TeamError::new(
            TEAM_ROLE_MEMORY_FULL,
            format!("这个角色的记忆已满 {ROLE_MEMORY_MAX_ENTRIES} 条，先合并或删掉旧的"),
        ));
    }
    let id = new_id();
    conn.execute(
        "INSERT INTO team_role_memory (id, role_id, text, tags_json, revision, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)",
        params![id, role_id, text, to_json(&tags)?, now],
    )?;
    get_role_memory(conn, role_id, &id)?
        .ok_or_else(|| TeamError::new(TEAM_STORE_FAILED, "记忆写入后读不到"))
}

fn require_revision(
    conn: &Connection,
    role_id: &str,
    id: &str,
    expected_revision: i64,
) -> Result<(), TeamError> {
    let entry = get_role_memory(conn, role_id, id)?
        .ok_or_else(|| TeamError::new(TEAM_ROLE_MEMORY_NOT_FOUND, "没有这条记忆"))?;
    if entry.revision != expected_revision {
        return Err(TeamError::new(
            TEAM_ROLE_MEMORY_CONFLICT,
            format!("记忆已被改过（当前版本 {}），请重新读取", entry.revision),
        ));
    }
    Ok(())
}

pub fn update_role_memory(
    conn: &Connection,
    role_id: &str,
    id: &str,
    text: &str,
    tags: Option<Vec<String>>,
    expected_revision: i64,
    now: i64,
) -> Result<RoleMemoryEntry, TeamError> {
    let text = clean_text(text)?;
    require_revision(conn, role_id, id, expected_revision)?;
    match tags {
        Some(tags) => conn.execute(
            "UPDATE team_role_memory SET text = ?1, tags_json = ?2, revision = revision + 1,
                 updated_at = ?3 WHERE role_id = ?4 AND id = ?5",
            params![text, to_json(&clean_tags(tags)?)?, now, role_id, id],
        )?,
        None => conn.execute(
            "UPDATE team_role_memory SET text = ?1, revision = revision + 1, updated_at = ?2
             WHERE role_id = ?3 AND id = ?4",
            params![text, now, role_id, id],
        )?,
    };
    get_role_memory(conn, role_id, id)?
        .ok_or_else(|| TeamError::new(TEAM_STORE_FAILED, "记忆更新后读不到"))
}

/// 模型删除要带版本号，界面删除不用（`expected_revision` 为 `None`）。
pub fn forget_role_memory(
    conn: &Connection,
    role_id: &str,
    id: &str,
    expected_revision: Option<i64>,
) -> Result<(), TeamError> {
    match expected_revision {
        Some(revision) => require_revision(conn, role_id, id, revision)?,
        None if get_role_memory(conn, role_id, id)?.is_none() => {
            return Err(TeamError::new(TEAM_ROLE_MEMORY_NOT_FOUND, "没有这条记忆"));
        }
        None => {}
    }
    conn.execute(
        "DELETE FROM team_role_memory WHERE role_id = ?1 AND id = ?2",
        [role_id, id],
    )?;
    Ok(())
}
