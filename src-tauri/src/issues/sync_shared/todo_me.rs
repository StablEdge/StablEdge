//! Me 档的本地待办同步钩子：没有 UB 待办上云、没有同事派任务，任务全是本机自建的，写操作只动
//! 本机。接口与团队版 `issues::sync::todo_hooks` 一致（经 [`super`] 按形态切换）。
//!
//! - 只读守卫：本机任务从不只读。
//! - 删除（软删）：记下删除前是否还开着，未结束的以 cancelled 结束；恢复：删除前开着的重新打开
//!   （空闲），已结束的保持结束。不上传。
//! - 详情附加信息：本机任务都能删、能恢复，没有未同步、撤回或执行区只读。

use super::DeleteBlock;
use crate::issues::codes::{IssueError, IssueResult, ISSUE_NOT_FOUND, ISSUE_STATE};
use crate::issues::constants::{history_kind as hk, HISTORY_ACTOR_SELF};
use crate::issues::model::{IssueTodoInfo, Outcome, Phase};
use crate::issues::todo_meta::{self, TodoMeta};
use crate::issues::{lifecycle, rows};
use rusqlite::Connection;

/// 删除时任务还开着：记进 `todo_prev_status`，恢复时据此重新打开。团队版这一列记 UB 状态，Me 没有
/// UB，只记这一个值。
const PREV_STATUS_OPEN: &str = "open";

/// 要做的写操作属于哪一类（与团队版同形；Me 下两类都放行）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteKind {
    /// 执行区（回复、验收、停止、结束、恢复等）。
    Execution,
    /// 只改私密标记。
    Privacy,
}

/// 写之前调用。Me 没有拉回的只读镜像，总是放行。
pub fn ensure_writable(_conn: &Connection, _issue_id: &str, _kind: WriteKind) -> IssueResult<()> {
    Ok(())
}

fn existing(conn: &Connection, issue_id: &str) -> IssueResult<TodoMeta> {
    todo_meta::get(conn, issue_id)?
        .ok_or_else(|| IssueError::new(ISSUE_NOT_FOUND, format!("任务 {issue_id} 不存在")))
}

/// 本机删除（软删）。已删除的返回 `ISSUE_STATE`。
pub fn delete(conn: &mut Connection, issue_id: &str, now: i64) -> IssueResult<()> {
    let tx = conn.transaction()?;
    if existing(&tx, issue_id)?.deleted {
        return Err(IssueError::new(ISSUE_STATE, "这条待办已经删除"));
    }
    let open = rows::get(&tx, issue_id, now)?.record.phase == Phase::Open;
    todo_meta::set_prev_status(&tx, issue_id, open.then_some(PREV_STATUS_OPEN))?;
    todo_meta::set_deleted(&tx, issue_id, true, Some(now))?;
    if open {
        lifecycle::end(
            &tx,
            issue_id,
            HISTORY_ACTOR_SELF,
            Outcome::Cancelled,
            "",
            now,
        )?;
    }
    rows::add_history(&tx, issue_id, HISTORY_ACTOR_SELF, hk::TODO_DELETED, "", now)?;
    tx.commit()?;
    Ok(())
}

/// 本机恢复。没删除的返回 `ISSUE_STATE`。
pub fn restore(conn: &mut Connection, issue_id: &str, now: i64) -> IssueResult<()> {
    let tx = conn.transaction()?;
    let meta = existing(&tx, issue_id)?;
    if !meta.deleted {
        return Err(IssueError::new(ISSUE_STATE, "这条待办没有删除"));
    }
    todo_meta::set_deleted(&tx, issue_id, false, Some(now))?;
    todo_meta::set_prev_status(&tx, issue_id, None)?;
    let ended = rows::get(&tx, issue_id, now)?.record.phase == Phase::Ended;
    if ended && meta.prev_status.as_deref() == Some(PREV_STATUS_OPEN) {
        super::reopen_row(&tx, issue_id, now)?;
    }
    rows::add_history(
        &tx,
        issue_id,
        HISTORY_ACTOR_SELF,
        hk::TODO_RESTORED,
        "",
        now,
    )?;
    tx.commit()?;
    Ok(())
}

/// 标 / 取消私密（只在本机）。
pub fn set_private(conn: &Connection, issue_id: &str, private: bool, now: i64) -> IssueResult<()> {
    todo_meta::set_private(conn, issue_id, private, Some(now)).map_err(Into::into)
}

/// Me 没有上传，什么也不做。
pub fn upload_now(_conn: &Connection, _issue_id: &str, _now: i64) -> IssueResult<()> {
    Ok(())
}

/// Me 没有 UB 待办镜像。
pub fn is_mirror_source(_raw: &str) -> bool {
    false
}

/// 详情页用的待办附加信息：本机任务都能删、能恢复。
pub fn todo_info(conn: &Connection, issue_id: &str) -> IssueResult<IssueTodoInfo> {
    let meta = todo_meta::get(conn, issue_id)?.unwrap_or_default();
    Ok(IssueTodoInfo {
        deleted: meta.deleted,
        private: meta.private,
        unsynced: false,
        deletable: true,
        restorable: true,
        delete_block: None::<DeleteBlock>,
        revoked: false,
        read_only: false,
    })
}
