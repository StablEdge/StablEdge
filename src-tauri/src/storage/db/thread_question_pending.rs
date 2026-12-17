//! 跨主对话汇总待答问题（Q175 ②「全局待答」）：只读，复用本表的列清单与行解码。
//!
//! 只列 `status = pending` 且主对话存在、未隐藏、在 `thread_link` 里确实是主对话（至少挂着一个从对话）
//! 的问题。历史上「自成一组」的来信对话记录不改库，只是不再统计；等得最久的在前（`created_at_ms` 升序，
//! 同一毫秒按主对话、编号排，结果稳定）。顺手带出主对话与来源对话的当前标题，界面不必再逐条查。
//!
//! [`answered_threads`]：有已答、还能回传的问题的对话（纯终端宿主投递环补查用）。

use rusqlite::{params, Connection};

use super::{question_from_row, QuestionRow, SELECT_QUESTION, STATUS_ANSWERED, STATUS_PENDING};

/// 汇总里的一行：问题本身 + 两个对话的当前标题（对话已不存在时为 `None`）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingQuestionRow {
    pub question: QuestionRow,
    pub master_title: Option<String>,
    pub source_thread_title: Option<String>,
}

/// 问题列清单加上表别名 `q.`（要和 `thread` 表连接，`id` / `title` 会重名），连同列数。
fn qualified_columns() -> (String, usize) {
    let columns: Vec<String> = SELECT_QUESTION
        .split(',')
        .map(|column| format!("q.{}", column.trim()))
        .collect();
    let count = columns.len();
    (columns.join(", "), count)
}

/// 所有主对话里还在等回答的问题，等得最久的在前。
pub fn pending_all(conn: &Connection) -> rusqlite::Result<Vec<PendingQuestionRow>> {
    let (columns, master_title_column) = qualified_columns();
    let source_title_column = master_title_column + 1;
    let mut statement = conn.prepare(&format!(
        "SELECT {columns}, m.title, s.title
           FROM thread_question q
           JOIN thread m ON m.id = q.master_thread_id AND m.is_hidden = 0
           LEFT JOIN thread s ON s.id = q.source_thread_id
          WHERE q.status = ?1
            AND EXISTS (SELECT 1 FROM thread_link l WHERE l.master_thread_id = q.master_thread_id)
          ORDER BY q.created_at_ms, q.master_thread_id, q.no"
    ))?;
    let rows = statement.query_map([STATUS_PENDING], |row| {
        Ok(PendingQuestionRow {
            question: question_from_row(row)?,
            master_title: row.get(master_title_column)?,
            source_thread_title: row.get(source_title_column)?,
        })
    })?;
    rows.collect()
}

/// 回答要送往的对话：已答、不是卡片镜像、回传次数没到上限（租约中的也算，认领时再筛）。
pub fn answered_threads(conn: &Connection, max_attempts: i64) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT DISTINCT answer_to_thread_id FROM thread_question
          WHERE status = ?1 AND card_kind IS NULL AND delivery_attempts < ?2
          ORDER BY answer_to_thread_id",
    )?;
    let rows = statement.query_map(params![STATUS_ANSWERED, max_attempts], |row| row.get(0))?;
    rows.collect()
}
