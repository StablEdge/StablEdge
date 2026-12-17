//! 角色经验（`team_role_experience`）：成员在验收通过的任务里写下的心得，派活时取相关的几条附在任务前面。
//!
//! 同一角色在所有办公室共用，随角色删除。每个角色有条数上限，满了淘汰验证次数最少、最久没用的那条。

use super::codes::*;
use super::constants::{
    EXPERIENCE_BODY_MAX_CHARS, EXPERIENCE_KEYWORDS_MAX, EXPERIENCE_KEYWORD_MAX_CHARS,
    EXPERIENCE_MAX_ENTRIES, EXPERIENCE_RELATED_LIMIT_MAX, EXPERIENCE_TITLE_MAX_CHARS,
};
use super::store::{from_json, new_id, to_json};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoleExperience {
    pub id: String,
    pub role_id: String,
    pub title: String,
    pub body: String,
    pub keywords: Vec<String>,
    /// 派活时被附上过几次。
    pub hits: i64,
    /// 验收通过时被写下或印证过几次。
    pub verified: i64,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_used_at: Option<i64>,
}

const COLUMNS: &str =
    "id, role_id, title, body, keywords_json, hits, verified, created_at, updated_at, last_used_at";

fn read_entry(row: &Row<'_>) -> rusqlite::Result<RoleExperience> {
    let keywords: String = row.get(4)?;
    Ok(RoleExperience {
        id: row.get(0)?,
        role_id: row.get(1)?,
        title: row.get(2)?,
        body: row.get(3)?,
        keywords: from_json(&keywords, 4)?,
        hits: row.get(5)?,
        verified: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        last_used_at: row.get(9)?,
    })
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

/// 经验由模型写，超长的截断、过长的关键词丢掉，不因此报错。
fn clean_keywords(keywords: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut cleaned: Vec<String> = Vec::new();
    for keyword in keywords {
        let keyword = keyword.trim().to_owned();
        let fits = !keyword.is_empty() && keyword.chars().count() <= EXPERIENCE_KEYWORD_MAX_CHARS;
        if fits
            && !cleaned
                .iter()
                .any(|seen| seen.eq_ignore_ascii_case(&keyword))
        {
            cleaned.push(keyword);
        }
    }
    cleaned.truncate(EXPERIENCE_KEYWORDS_MAX);
    cleaned
}

fn clean_title(title: &str) -> Result<String, TeamError> {
    let title = clip(title, EXPERIENCE_TITLE_MAX_CHARS);
    if title.is_empty() {
        return Err(TeamError::new(TEAM_INVALID_INPUT, "经验标题不能为空"));
    }
    Ok(title)
}

/// 最近改过的在前。
pub fn list_experience(conn: &Connection, role_id: &str) -> rusqlite::Result<Vec<RoleExperience>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM team_role_experience WHERE role_id = ?1
         ORDER BY updated_at DESC, id"
    ))?;
    let rows = stmt.query_map([role_id], read_entry)?;
    rows.collect()
}

pub fn get_experience(
    conn: &Connection,
    role_id: &str,
    id: &str,
) -> rusqlite::Result<Option<RoleExperience>> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM team_role_experience WHERE role_id = ?1 AND id = ?2"),
        [role_id, id],
        read_entry,
    )
    .optional()
}

/// 与一段文字相关的经验：关键词或标题在文字里出现得越多越相关；一样相关时验证多的、新的在前。
/// 一个也没出现的不算。
pub fn related_experience(
    conn: &Connection,
    role_id: &str,
    text: &str,
    limit: u32,
) -> rusqlite::Result<Vec<RoleExperience>> {
    let text = text.to_lowercase();
    let mut scored: Vec<(usize, RoleExperience)> = list_experience(conn, role_id)?
        .into_iter()
        .filter_map(|entry| {
            let keywords = entry
                .keywords
                .iter()
                .filter(|keyword| text.contains(&keyword.to_lowercase()))
                .count();
            let title = usize::from(text.contains(&entry.title.to_lowercase()));
            let score = keywords + title;
            (score > 0).then_some((score, entry))
        })
        .collect();
    scored.sort_by(|(a_score, a), (b_score, b)| {
        b_score
            .cmp(a_score)
            .then(b.verified.cmp(&a.verified))
            .then(b.updated_at.cmp(&a.updated_at))
    });
    let limit = limit.clamp(1, EXPERIENCE_RELATED_LIMIT_MAX) as usize;
    Ok(scored
        .into_iter()
        .take(limit)
        .map(|(_, entry)| entry)
        .collect())
}

/// 派活时附上了这些经验。
pub fn mark_used(
    conn: &Connection,
    role_id: &str,
    ids: &[String],
    now: i64,
) -> rusqlite::Result<()> {
    for id in ids {
        conn.execute(
            "UPDATE team_role_experience SET hits = hits + 1, last_used_at = ?1
             WHERE role_id = ?2 AND id = ?3",
            params![now, role_id, id],
        )?;
    }
    Ok(())
}

/// 满了先淘汰验证次数最少、最久没用（没用过按写下的时间）的那条。
fn evict_if_full(conn: &Connection, role_id: &str) -> rusqlite::Result<()> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM team_role_experience WHERE role_id = ?1",
        [role_id],
        |row| row.get(0),
    )?;
    if count < EXPERIENCE_MAX_ENTRIES {
        return Ok(());
    }
    conn.execute(
        "DELETE FROM team_role_experience WHERE id IN (
             SELECT id FROM team_role_experience WHERE role_id = ?1
             ORDER BY verified, COALESCE(last_used_at, created_at), created_at
             LIMIT ?2)",
        params![role_id, count - EXPERIENCE_MAX_ENTRIES + 1],
    )?;
    Ok(())
}

pub fn add_experience(
    conn: &Connection,
    role_id: &str,
    title: &str,
    body: &str,
    keywords: Vec<String>,
    now: i64,
) -> Result<RoleExperience, TeamError> {
    let title = clean_title(title)?;
    let body = clip(body, EXPERIENCE_BODY_MAX_CHARS);
    evict_if_full(conn, role_id)?;
    let id = new_id();
    conn.execute(
        "INSERT INTO team_role_experience
             (id, role_id, title, body, keywords_json, hits, verified, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, 0, 1, ?6, ?6)",
        params![
            id,
            role_id,
            title,
            body,
            to_json(&clean_keywords(keywords))?,
            now
        ],
    )?;
    get_experience(conn, role_id, &id)?
        .ok_or_else(|| TeamError::new(TEAM_STORE_FAILED, "经验写入后读不到"))
}

/// 又一次印证了同一件事：改写标题与正文，关键词合并，验证次数加一。
pub fn merge_experience(
    conn: &Connection,
    role_id: &str,
    id: &str,
    title: &str,
    body: &str,
    keywords: Vec<String>,
    now: i64,
) -> Result<RoleExperience, TeamError> {
    let current = get_experience(conn, role_id, id)?
        .ok_or_else(|| TeamError::new(TEAM_EXPERIENCE_NOT_FOUND, "没有这条经验"))?;
    let title = clean_title(title)?;
    let body = clip(body, EXPERIENCE_BODY_MAX_CHARS);
    let keywords = clean_keywords(current.keywords.into_iter().chain(keywords));
    conn.execute(
        "UPDATE team_role_experience SET title = ?1, body = ?2, keywords_json = ?3,
             verified = verified + 1, updated_at = ?4 WHERE role_id = ?5 AND id = ?6",
        params![title, body, to_json(&keywords)?, now, role_id, id],
    )?;
    get_experience(conn, role_id, id)?
        .ok_or_else(|| TeamError::new(TEAM_STORE_FAILED, "经验更新后读不到"))
}

pub fn delete_experience(conn: &Connection, role_id: &str, id: &str) -> Result<(), TeamError> {
    let changed = conn.execute(
        "DELETE FROM team_role_experience WHERE role_id = ?1 AND id = ?2",
        [role_id, id],
    )?;
    if changed == 0 {
        return Err(TeamError::new(TEAM_EXPERIENCE_NOT_FOUND, "没有这条经验"));
    }
    Ok(())
}
