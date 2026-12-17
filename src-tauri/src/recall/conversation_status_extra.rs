//! `conversation(action="status")` 的扩展事实（0.4.6），只读库：
//! - `todo` / `last_reply`：倒序有界扫描逐段行（`row_scan.rs`，预算 [`STATUS_SCAN_BUDGET`]），两样都找到就停，
//!   扫不到或 v48 旧格式线程不输出。清单口径同 sidecar `workspace_head.todos_pairs_marker`；sidecar 内存里
//!   有本进程记下的清单时优先用内存（`thread_todo_cache.py`），这里是重启后的兜底；清单同一轮里原位更新，
//!   `at_ms` 取段的 `createdAt`，可能早于最后一次更新。`last_reply.kind` 同 `get` 的进度话口径（`mark_page`）。
//! - `peer_replies`：本对话主动发出（不含回信本身）、还没收到回复的最近 [`PEER_REPLIES_MAX`] 条，收件对话已删除的
//!   不算。只表示还没收到回复，对方不一定会回。

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::Value;

use super::conversation::{visible_segment, VisibleConversationSegment, RECALL_INDEX_UNAVAILABLE};
use super::final_reply::PROGRESS_ROLE;
use super::final_reply_recall::mark_page;
use super::row_scan::{scan_rows, ScanBudget, ScanQuery, ORDER_BACKWARD, ROW_PARSE_MAX_BYTES};
use crate::issues::progress::TODO_SEG_TYPE;
use crate::storage::db::peer_message::STATUS_DELIVERED;
use crate::storage::db::thread_content::is_missing_table;

/// 单个对话的倒序扫描预算；一次 status 最多查 `STATUS_MAX_THREADS` 个对话。
pub const STATUS_SCAN_BUDGET: ScanBudget = ScanBudget {
    rows: 1_000,
    bytes: 8 * 1024 * 1024,
    row_max_bytes: ROW_PARSE_MAX_BYTES,
};
/// `last_reply.summary` 取正文末尾的字符数（按 Unicode 字符计，不按字节）。
pub const LAST_REPLY_SUMMARY_CHARS: usize = 200;
pub const SUMMARY_ELLIPSIS: &str = "…";
pub const PEER_REPLIES_MAX: i64 = 5;
pub const REPLY_KIND_FINAL: &str = "final";
pub const REPLY_KIND_PROGRESS: &str = "progress";
/// 清单状态，与 `todo_write` 的 status 相同。
pub const TODO_PENDING: &str = "pending";
pub const TODO_IN_PROGRESS: &str = "in_progress";
pub const TODO_COMPLETED: &str = "completed";

/// 段 JSON 里用到的键，与前端 `ChatSegment` / sidecar `normalize_todos` 一致。
const SEG_TYPE_KEY: &str = "segType";
const SEG_CREATED_AT_KEY: &str = "createdAt";
const SEG_METADATA_KEY: &str = "metadata";
const SEG_TODOS_KEY: &str = "todos";
const TODO_CONTENT_KEY: &str = "content";
const TODO_STATUS_KEY: &str = "status";
const TODO_ACTIVE_FORM_KEY: &str = "activeForm";
/// 正文段的角色（`visible_segment`）；倒序扫描时先按子串粗筛，含它或清单段类型的行才解析 JSON。
const TEXT_ROLE: &str = "assistant_final";
const ASSISTANT_MARK: &str = "assistant";

const PEER_PENDING_SQL: &str = "SELECT p.id, p.to_thread_id, t.title, p.created_at_ms, p.status
     FROM peer_message p JOIN thread t ON t.id = p.to_thread_id
     WHERE p.from_thread_id = ?1 AND p.replied_at_ms IS NULL AND p.in_reply_to IS NULL
     ORDER BY p.created_at_ms DESC LIMIT ?2";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TodoFacts {
    /// 当前项的位置（从 1 起）；全部完成时等于 `total`。
    pub index: usize,
    pub total: usize,
    pub done: usize,
    /// 进行中项的 activeForm（没有时用 content），否则第一个未完成项的 content；全部完成时不输出。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<String>,
    /// 当前项状态：`in_progress` / `pending`；全部完成时为 `completed`。
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LastReplyFacts {
    pub summary: String,
    pub kind: String,
    pub segment_id: String,
    /// 段的 `ord`，即 `get` 分页的 `index`；`get(before=index+1)` 可读到这一段全文。
    pub index: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PeerReplyFacts {
    pub message_id: String,
    pub to_thread_id: String,
    pub to_title: String,
    pub sent_at_ms: i64,
    /// 已投递到对方对话（否则还在排队）。
    pub delivered: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StatusExtras {
    pub todo: Option<TodoFacts>,
    pub last_reply: Option<LastReplyFacts>,
    pub peer_replies: Vec<PeerReplyFacts>,
}

fn storage_error(error: rusqlite::Error) -> String {
    format!("{RECALL_INDEX_UNAVAILABLE}: {error}")
}

/// 正文末尾 [`LAST_REPLY_SUMMARY_CHARS`] 个字符，超长时开头加 [`SUMMARY_ELLIPSIS`]。
/// 按 `char`（Unicode 标量值）切，不会切坏代理对或多字节字符。
pub fn tail_summary(text: &str) -> String {
    let text = text.trim();
    let count = text.chars().count();
    if count <= LAST_REPLY_SUMMARY_CHARS {
        return text.to_owned();
    }
    let start = text
        .char_indices()
        .nth(count - LAST_REPLY_SUMMARY_CHARS)
        .map_or(text.len(), |(at, _)| at);
    format!("{SUMMARY_ELLIPSIS}{}", &text[start..])
}

fn text_field<'a>(item: &'a Value, key: &str) -> &'a str {
    item.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
}

/// `todo_list` 段的 `metadata.todos` → 进度；没有一条有内容的项时返回 `None`。
pub fn todo_facts(segment: &Value) -> Option<TodoFacts> {
    let items = segment
        .get(SEG_METADATA_KEY)?
        .get(SEG_TODOS_KEY)?
        .as_array()?;
    let named: Vec<(&str, &str, &str)> = items
        .iter()
        .map(|item| {
            (
                text_field(item, TODO_CONTENT_KEY),
                text_field(item, TODO_STATUS_KEY),
                text_field(item, TODO_ACTIVE_FORM_KEY),
            )
        })
        .filter(|(content, _, _)| !content.is_empty())
        .collect();
    if named.is_empty() {
        return None;
    }
    let total = named.len();
    let done = named
        .iter()
        .filter(|(_, status, _)| *status == TODO_COMPLETED)
        .count();
    let active = named
        .iter()
        .position(|(_, status, _)| *status == TODO_IN_PROGRESS);
    let pending = named
        .iter()
        .position(|(_, status, _)| *status != TODO_COMPLETED);
    let at_ms = segment.get(SEG_CREATED_AT_KEY).and_then(Value::as_i64);
    let (index, current, status) = match (active, pending) {
        (Some(at), _) => {
            let (content, _, active_form) = named[at];
            let label = if active_form.is_empty() {
                content
            } else {
                active_form
            };
            (at + 1, Some(label.to_owned()), TODO_IN_PROGRESS)
        }
        (None, Some(at)) => (at + 1, Some(named[at].0.to_owned()), TODO_PENDING),
        (None, None) => (total, None, TODO_COMPLETED),
    };
    Some(TodoFacts {
        index,
        total,
        done,
        current,
        status: status.to_owned(),
        at_ms,
    })
}

/// 倒序扫描中最后一条助手正文段及其 `createdAt`。
type LatestReply = (VisibleConversationSegment, Option<i64>);

/// 处理倒序扫描到的一行：还缺清单就认清单段，还缺回复就认助手正文段。
fn visit_row(
    ord: i64,
    content: &str,
    todo: &mut Option<TodoFacts>,
    reply: &mut Option<LatestReply>,
) {
    let want_todo = todo.is_none() && content.contains(TODO_SEG_TYPE);
    let want_reply = reply.is_none() && content.contains(ASSISTANT_MARK);
    if !want_todo && !want_reply {
        return;
    }
    let Ok(value) = serde_json::from_str::<Value>(content) else {
        return;
    };
    let seg_type = value.get(SEG_TYPE_KEY).and_then(Value::as_str);
    if want_todo && seg_type == Some(TODO_SEG_TYPE) {
        *todo = todo_facts(&value);
        return;
    }
    if !want_reply {
        return;
    }
    let found = usize::try_from(ord)
        .ok()
        .and_then(|position| visible_segment(position, &value))
        .filter(|segment| segment.role == TEXT_ROLE);
    if let Some(mut segment) = found {
        segment.index = Some(ord);
        let at_ms = value.get(SEG_CREATED_AT_KEY).and_then(Value::as_i64);
        *reply = Some((segment, at_ms));
    }
}

fn reply_facts(segment: VisibleConversationSegment, at_ms: Option<i64>) -> LastReplyFacts {
    let kind = if segment.role == PROGRESS_ROLE {
        REPLY_KIND_PROGRESS
    } else {
        REPLY_KIND_FINAL
    };
    LastReplyFacts {
        summary: tail_summary(&segment.content),
        kind: kind.to_owned(),
        segment_id: segment.segment_id,
        index: segment.index.unwrap_or_default(),
        at_ms,
    }
}

/// 倒序有界扫描：最新的清单段与最后一条助手正文段，两样都找到就停。
fn scan_latest(
    conn: &Connection,
    thread_id: &str,
) -> Result<(Option<TodoFacts>, Option<LastReplyFacts>), String> {
    let mut todo: Option<TodoFacts> = None;
    let mut reply: Option<LatestReply> = None;
    let query = ScanQuery {
        thread_id,
        condition: String::new(),
        params: Vec::new(),
        order: ORDER_BACKWARD,
    };
    let scanned = scan_rows(conn, query, STATUS_SCAN_BUDGET, |ord, content| {
        if let Some(content) = content {
            visit_row(ord, content, &mut todo, &mut reply);
        }
        todo.is_none() || reply.is_none()
    });
    match scanned {
        Err(error) if is_missing_table(&error) => return Ok((None, None)),
        Err(error) => return Err(storage_error(error)),
        Ok(_) => {}
    }
    let Some((segment, at_ms)) = reply else {
        return Ok((todo, None));
    };
    let marked = mark_page(conn, thread_id, vec![segment])?;
    let last_reply = marked
        .into_iter()
        .next()
        .map(|segment| reply_facts(segment, at_ms));
    Ok((todo, last_reply))
}

/// 本对话主动发出、还没收到回复的跨对话消息（最近的在前）。
fn peer_replies(conn: &Connection, thread_id: &str) -> Result<Vec<PeerReplyFacts>, String> {
    let mut statement = match conn.prepare(PEER_PENDING_SQL) {
        Err(error) if is_missing_table(&error) => return Ok(Vec::new()),
        other => other.map_err(storage_error)?,
    };
    let rows = statement
        .query_map(params![thread_id, PEER_REPLIES_MAX], |row| {
            Ok(PeerReplyFacts {
                message_id: row.get(0)?,
                to_thread_id: row.get(1)?,
                to_title: row.get(2)?,
                sent_at_ms: row.get(3)?,
                delivered: row.get::<_, String>(4)? == STATUS_DELIVERED,
            })
        })
        .map_err(storage_error)?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(storage_error)
}

/// 一个可见对话的扩展事实；各项读不到时为空，不报错。库读失败（含被期限中断）时报错。
pub fn status_extras(conn: &Connection, thread_id: &str) -> Result<StatusExtras, String> {
    let (todo, last_reply) = scan_latest(conn, thread_id)?;
    Ok(StatusExtras {
        todo,
        last_reply,
        peer_replies: peer_replies(conn, thread_id)?,
    })
}

#[cfg(test)]
#[path = "conversation_status_extra_tests.rs"]
mod tests;
