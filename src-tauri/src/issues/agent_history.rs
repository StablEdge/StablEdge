//! Agent 出口的任务历史（Q315 后续）：`/secure/issue` 的 `get` 带上最近几条历史。
//!
//! 处理顺序固定：取最近 [`AGENT_HISTORY_MAX_ENTRIES`] 条 → 每条正文截到
//! [`AGENT_HISTORY_ENTRY_MAX_CHARS`] 字 → 按任务副本（[`super::untrusted::shield_record`]）的口径
//! 处理 → [`wrap_history`] 按种类包外部条目 → 被截断的条目在边界外补一句截断说明。
//!
//! - 「任务副本口径」：外部来源任务的标题在副本里是包好的，而 `created` 历史的正文就是标题原文，
//!   不处理就会借历史把原文带出去；所以外部来源任务的 [`RECORD_TEXT_KINDS`] 条目同样包一层。
//! - [`wrap_history`] 只看宿主记录的 `kind`（[`super::untrusted::EXTERNAL_HISTORY_KINDS`]），不看正文。
//! - 截断说明是宿主写的，放在边界之外；它本身不含尖括号。
//! - actor 也可能来自外部平台（外部评论的作者名）：一律转义形似边界的串并截短。
//!
//! 库里与界面仍是原文，这里只给 Agent 出口用。

use super::codes::IssueResult;
use super::constants::history_kind as hk;
use super::model::IssueHistoryEntry;
use super::rows;
use super::untrusted::{escape_tags, wrap_history, wrap_untrusted};
use rusqlite::Connection;

/// Agent 出口一次最多带几条历史（新的在前）。
pub const AGENT_HISTORY_MAX_ENTRIES: usize = 20;
/// 每条历史正文最多保留的字符数，超出截断并注明。
pub const AGENT_HISTORY_ENTRY_MAX_CHARS: usize = 1_000;
/// actor 最多保留的字符数。
pub const AGENT_HISTORY_ACTOR_MAX_CHARS: usize = 80;
/// 正文就是任务字段（标题）原文的历史种类：外部来源任务按任务副本口径包裹。
pub const RECORD_TEXT_KINDS: &[&str] = &[hk::CREATED];

/// 截断说明（宿主写的，放在边界之外）。
pub fn clipped_note(total_chars: usize) -> String {
    format!("（本条共 {total_chars} 字，已截断，只保留前 {AGENT_HISTORY_ENTRY_MAX_CHARS} 字）")
}

/// 最近 [`AGENT_HISTORY_MAX_ENTRIES`] 条历史原文（新的在前），尚未处理。
pub fn recent(conn: &Connection, issue_id: &str) -> IssueResult<Vec<IssueHistoryEntry>> {
    let mut entries = rows::history(conn, issue_id)?;
    entries.truncate(AGENT_HISTORY_MAX_ENTRIES);
    Ok(entries)
}

/// Agent 出口处理：截断 → 任务副本口径 → [`wrap_history`] → 截断说明。`external` 是任务本身是否
/// 外部来源（[`super::untrusted::source_external`]）。
pub fn shield(entries: &mut Vec<IssueHistoryEntry>, external: bool) {
    entries.truncate(AGENT_HISTORY_MAX_ENTRIES);
    let mut clipped = Vec::with_capacity(entries.len());
    for entry in entries.iter_mut() {
        let total = entry.text.chars().count();
        if total > AGENT_HISTORY_ENTRY_MAX_CHARS {
            entry.text = entry
                .text
                .chars()
                .take(AGENT_HISTORY_ENTRY_MAX_CHARS)
                .collect();
            clipped.push(Some(total));
        } else {
            clipped.push(None);
        }
        entry.actor = escape_tags(&entry.actor)
            .chars()
            .take(AGENT_HISTORY_ACTOR_MAX_CHARS)
            .collect();
        if external && RECORD_TEXT_KINDS.contains(&entry.kind.as_str()) {
            entry.text = wrap_untrusted(&entry.text, true);
        }
    }
    wrap_history(entries);
    for (entry, total) in entries.iter_mut().zip(clipped) {
        if let Some(total) = total {
            entry.text.push('\n');
            entry.text.push_str(&clipped_note(total));
        }
    }
}
