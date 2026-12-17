//! `conversation(action="status")` 的宿主侧事实：可见性、错误条报告、最近一轮的中断记录、
//! 最近活动时间。是否在跑、子代理、后台等待、待用户处理这些运行时状态在 sidecar 内存里，
//! 由 sidecar 合并后给出 `state`；这里只读库，不写。
//!
//! 可见性与 `get` 同一判定（[`super::conversation::visible_thread_workspace`]）：隐藏线程
//! （任务、子代理线程）一律 `CONVERSATION_NOT_VISIBLE`。可见对话另带清单进度、最后回复摘要与未收到回复的
//! 跨对话消息（[`super::conversation_status_extra`]），空值不输出。

use rusqlite::Connection;
use serde::Serialize;
use serde_json::Value;

use super::conversation::{
    visible_thread_workspace, CONVERSATION_NOT_VISIBLE, RECALL_INDEX_UNAVAILABLE,
    RECALL_RESULT_LIMIT_EXCEEDED,
};
use super::conversation_status_extra::{
    status_extras, LastReplyFacts, PeerReplyFacts, StatusExtras, TodoFacts,
};
use crate::storage::db::{thread_error_notice, turn_interrupt};

/// 一次最多查几个对话；与 sidecar `CONVERSATION_STATUS_MAX_THREADS` 一致。
pub const STATUS_MAX_THREADS: usize = 20;
/// 中断记录仍是 `running`、而 sidecar 没有在途流时按应用中途退出处理。
pub const REASON_APP_EXIT: &str = "app_exit";

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct InterruptFacts {
    pub assistant_turn_id: String,
    pub reason: String,
    pub at_ms: i64,
    /// 宿主记录仍是 `running`：要么就是正在跑的这一轮，要么是应用中途退出留下的。
    pub running: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ThreadStatusFacts {
    pub thread_id: String,
    pub visible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_uuid: Option<String>,
    /// 错误条的结构化报告，`thread_error_notice.report_json` 原样解析（键即「复制详情」行键）。
    pub error: Option<Value>,
    pub interrupt: Option<InterruptFacts>,
    pub last_activity_at_ms: Option<i64>,
    /// Agent 常驻终端里仍在运行的会话数（仅供参考，不决定 state）；由路由在读库后补上。
    pub shells_busy: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub todo: Option<TodoFacts>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_reply: Option<LastReplyFacts>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub peer_replies: Vec<PeerReplyFacts>,
}

impl ThreadStatusFacts {
    fn not_visible(thread_id: &str) -> Self {
        Self {
            thread_id: thread_id.to_string(),
            visible: false,
            code: Some(CONVERSATION_NOT_VISIBLE.to_string()),
            workspace_uuid: None,
            error: None,
            interrupt: None,
            last_activity_at_ms: None,
            shells_busy: 0,
            todo: None,
            last_reply: None,
            peer_replies: Vec::new(),
        }
    }
}

/// 去首尾空白、去空串、按出现顺序去重；为空或超过上限时报 `RECALL_RESULT_LIMIT_EXCEEDED`。
pub fn normalize_thread_ids(ids: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for id in ids.iter().map(|id| id.trim()).filter(|id| !id.is_empty()) {
        if !out.iter().any(|seen| seen == id) {
            out.push(id.to_string());
        }
    }
    if out.is_empty() || out.len() > STATUS_MAX_THREADS {
        return Err(format!(
            "{RECALL_RESULT_LIMIT_EXCEEDED}: thread_id must list 1-{STATUS_MAX_THREADS} conversations"
        ));
    }
    Ok(out)
}

fn storage_error(error: rusqlite::Error) -> String {
    format!("{RECALL_INDEX_UNAVAILABLE}: {error}")
}

fn thread_updated_at(conn: &Connection, thread_id: &str) -> Result<Option<i64>, String> {
    conn.query_row(
        "SELECT CAST(updated_at AS INTEGER) FROM thread WHERE id = ?1",
        [thread_id],
        |row| row.get::<_, Option<i64>>(0),
    )
    .map_err(storage_error)
}

fn interrupt_facts(turn: turn_interrupt::StoredTurn) -> InterruptFacts {
    let reason = if turn.running && turn.record.reason.is_empty() {
        REASON_APP_EXIT.to_string()
    } else {
        turn.record.reason
    };
    InterruptFacts {
        assistant_turn_id: turn.assistant_turn_id,
        reason,
        at_ms: turn.record.at_ms,
        running: turn.running,
    }
}

/// 单个对话的库内事实。不可见时返回 `visible=false` 的条目而不是错误，批量查询其余照常。
pub fn thread_status_facts(
    conn: &Connection,
    thread_id: &str,
) -> Result<ThreadStatusFacts, String> {
    let Ok(workspace_uuid) = visible_thread_workspace(conn, thread_id) else {
        return Ok(ThreadStatusFacts::not_visible(thread_id));
    };
    let notice = thread_error_notice::get(conn, thread_id).map_err(storage_error)?;
    let interrupt = turn_interrupt::get(conn, thread_id)
        .map_err(storage_error)?
        .map(interrupt_facts);
    let last_activity_at_ms = [
        thread_updated_at(conn, thread_id)?,
        notice.as_ref().map(|row| row.updated_at_ms),
        interrupt.as_ref().map(|facts| facts.at_ms),
    ]
    .into_iter()
    .flatten()
    .filter(|at| *at > 0)
    .max();
    let error = notice.and_then(|row| serde_json::from_str::<Value>(&row.report_json).ok());
    let StatusExtras {
        todo,
        last_reply,
        peer_replies,
    } = status_extras(conn, thread_id)?;
    Ok(ThreadStatusFacts {
        thread_id: thread_id.to_string(),
        visible: true,
        code: None,
        workspace_uuid,
        error,
        interrupt,
        last_activity_at_ms,
        shells_busy: 0,
        todo,
        last_reply,
        peer_replies,
    })
}

#[cfg(test)]
#[path = "conversation_status_tests.rs"]
mod tests;
