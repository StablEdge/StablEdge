//! 跨主对话的待答汇总（Q175 ②「全局待答」）：待办页「等你回答」组与标题栏角标用。
//!
//! 只读、不需要账号作用域令牌（与 `thread_question_list` 一样）。只汇总问题表里的 `pending`；
//! sidecar 的 ask_user 内存计数不在这里，不计入。任务与问题的去重在前端（同一执行对话的
//! awaiting_answer 任务只显示问题行）。

use rusqlite::Connection;

use super::types::{QuestionError, ThreadQuestionPendingAll, ThreadQuestionPendingItem};
use crate::storage::db::thread_question as store;

pub fn pending_all(conn: &Connection) -> Result<ThreadQuestionPendingAll, QuestionError> {
    let items: Vec<ThreadQuestionPendingItem> = store::pending_all(conn)?
        .into_iter()
        .map(|row| ThreadQuestionPendingItem {
            question: row.question.into(),
            master_title: row.master_title,
            source_thread_title: row.source_thread_title,
        })
        .collect();
    let count = i64::try_from(items.len()).unwrap_or(i64::MAX);
    Ok(ThreadQuestionPendingAll { items, count })
}

#[cfg(test)]
#[path = "pending_tests.rs"]
mod tests;
