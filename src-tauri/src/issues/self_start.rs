//! 本人「开始做」（Q322）：负责人是本人、没有执行会话的任务，本人点开始后记下时间
//! `issue.self_started_at`，派生状态由 [`super::derive`] 读它推成「进行中」。
//!
//! 这一列是事实，不是状态：状态仍只在 `derive_status` 里推导。负责人或执行者一变（改派、结束、
//! 恢复、同事拒绝 / 取消后改回本人、UB 重开、软删）就清空，派生时也要求「本人负责、没有执行会话、
//! 不是同事派给我的映射」兜底。只在本机，不上传 UB（见 `sync::stabledge_constants::EXCLUDED_FIELDS`）。
//!
//! 迁移并进 v11（`migrations::migrate_v10_to_v11`）：可空、不回填，先查列再加，可重复执行；
//! 已是 v11 却缺这一列的库在 `migrate` 的末档兜底里补上。

use super::codes::{
    IssueError, IssueResult, ISSUE_COLLEAGUE_TRANSITION, ISSUE_NOT_SELF_OWNED, ISSUE_STATE,
};
use super::colleague::constants::ROLE_ASSIGNEE;
use super::constants::{history_kind as hk, HISTORY_ACTOR_SELF};
use super::model::{AssigneeKind, IssueRecord, Phase};
use super::rows::{self, add_history};
use super::sync_shared::todo as todo_sync;
use rusqlite::{params, Connection, Transaction};

pub const ISSUE_TABLE: &str = "issue";
pub const SELF_STARTED_AT_COLUMN: &str = "self_started_at";

/// 只在还没开始时记下开始时间；已开始的不改（幂等，不推进 `updated_at`）。
const START_SQL: &str = "UPDATE issue SET self_started_at = ?1, updated_at = ?1
     WHERE id = ?2 AND self_started_at IS NULL";
/// 停下只清这一列；没开始的不改。
const STOP_SQL: &str = "UPDATE issue SET self_started_at = NULL, updated_at = ?1
     WHERE id = ?2 AND self_started_at IS NOT NULL";

/// 本人点开始 / 停下前的检查（不改库）：任务未结束、本人负责且没有执行会话、不是同事派来的。
/// 同事负责（本机派出）或本机是同事派任务的接收方时，「开始做」走同事那套（`colleague::started`）。
pub fn ensure_self_owned(issue: &IssueRecord) -> IssueResult<()> {
    if issue.phase != Phase::Open {
        return Err(IssueError::new(ISSUE_STATE, "任务已结束"));
    }
    let colleague_assignee = issue
        .colleague
        .as_ref()
        .is_some_and(|c| c.role == ROLE_ASSIGNEE);
    if issue.assignee_kind == AssigneeKind::Colleague || colleague_assignee {
        return Err(IssueError::new(
            ISSUE_COLLEAGUE_TRANSITION,
            "同事派任务的开始做走派任务流程",
        ));
    }
    if issue.assignee_kind != AssigneeKind::SelfUser || issue.assignee_thread_id.is_some() {
        return Err(IssueError::new(
            ISSUE_NOT_SELF_OWNED,
            "负责人不是本人，不能由本人开始",
        ));
    }
    Ok(())
}

/// 本人开始做：记下开始时间，派生成「进行中」，并立即单独上传（UB 状态变 in_progress）。
pub fn start(conn: &mut Connection, id: &str, now: i64) -> IssueResult<IssueRecord> {
    toggle(conn, id, START_SQL, hk::SELF_STARTED, now)
}

/// 本人停下：只清开始时间，回到「空闲」。
pub fn stop(conn: &mut Connection, id: &str, now: i64) -> IssueResult<IssueRecord> {
    toggle(conn, id, STOP_SQL, hk::SELF_STOPPED, now)
}

fn toggle(
    conn: &mut Connection,
    id: &str,
    sql: &str,
    kind: &str,
    now: i64,
) -> IssueResult<IssueRecord> {
    let tx = conn.transaction()?;
    let issue = rows::get(&tx, id, now)?.record;
    ensure_self_owned(&issue)?;
    if tx.execute(sql, params![now, id])? == 0 {
        return Ok(issue);
    }
    add_history(&tx, id, HISTORY_ACTOR_SELF, kind, "", now)?;
    todo_sync::upload_now(&tx, id, now)?;
    tx.commit()?;
    Ok(rows::get(conn, id, now)?.record)
}

fn has_column(tx: &Transaction, table: &str, column: &str) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
}

/// 给 `issue` 加可空的 `self_started_at`，不回填；列已在就跳过。
pub fn migrate_self_started_column(tx: &Transaction) -> rusqlite::Result<()> {
    if has_column(tx, ISSUE_TABLE, SELF_STARTED_AT_COLUMN)? {
        return Ok(());
    }
    tx.execute_batch(&format!(
        "ALTER TABLE {ISSUE_TABLE} ADD COLUMN {SELF_STARTED_AT_COLUMN} INTEGER;"
    ))
}
