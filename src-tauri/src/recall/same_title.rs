//! `conversation(action="search")` 的同名标注：命中对话的标题在可见对话里不止一条时，
//! 列出同名的全部可见对话（完整 id、所属项目、最后活跃时间），免得模型按标题挑错对话。
//!
//! 只统计调用方可见的对话（当前账号 `user.db`、`is_hidden = 0`），包括没出现在命中里的
//! 同名对话。数据模型里没有「停用 / 归档」状态，这里不标。

use rusqlite::{params, Connection};
use serde::Serialize;

use super::thread_ref::{candidate_from_row, ThreadCandidate, CANDIDATE_COLUMNS, CANDIDATE_FROM};
use crate::recall::generated_contract::ConversationSearchHit;

/// 每个重名标题最多列出的对话数（命中里的对话排在前面）。
pub const SAME_TITLE_THREADS_MAX: usize = 10;

/// 一个重名标题：`total` 为可见同名对话总数，`threads` 最多 [`SAME_TITLE_THREADS_MAX`] 条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SameTitleGroup {
    pub title: String,
    pub total: usize,
    pub threads: Vec<ThreadCandidate>,
}

/// 命中里出现的标题中，可见同名对话不止一条的那些（按首次出现的顺序）。
pub fn same_title_groups(
    conn: &Connection,
    hits: &[ConversationSearchHit],
) -> rusqlite::Result<Vec<SameTitleGroup>> {
    let hit_ids: Vec<&str> = hits.iter().map(|hit| hit.thread_id.as_str()).collect();
    let hit_ids = serde_json::to_string(&hit_ids).unwrap_or_else(|_| "[]".to_owned());
    let mut titles: Vec<&str> = Vec::new();
    for hit in hits {
        if !titles.contains(&hit.title.as_str()) {
            titles.push(hit.title.as_str());
        }
    }
    let mut count =
        conn.prepare_cached("SELECT COUNT(*) FROM thread WHERE is_hidden = 0 AND title = ?1")?;
    let mut list = conn.prepare_cached(&format!(
        "SELECT {CANDIDATE_COLUMNS} FROM {CANDIDATE_FROM}
         WHERE t.is_hidden = 0 AND t.title = ?1
         ORDER BY t.id IN (SELECT value FROM json_each(?2)) DESC,
                  CAST(t.updated_at AS INTEGER) DESC
         LIMIT ?3"
    ))?;
    let mut groups = Vec::new();
    for title in titles {
        let total: i64 = count.query_row([title], |row| row.get(0))?;
        if total <= 1 {
            continue;
        }
        let threads = list
            .query_map(
                params![title, hit_ids, SAME_TITLE_THREADS_MAX as i64],
                candidate_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        groups.push(SameTitleGroup {
            title: title.to_owned(),
            total: usize::try_from(total).unwrap_or(usize::MAX),
            threads,
        });
    }
    Ok(groups)
}
