//! 接收方本机「开始做」/「撤回开始」（Q272③a）：只改映射的 `started_at`，不连 UB，不碰任务的
//! phase / activity / 交付 / 授权，也不触发交付。改完调 [`ColleagueUploadHook::mark_now`]。

use super::constants::{status, ROLE_ASSIGNEE};
use super::store::{self, TaskRow};
use super::upload_hook::ColleagueUploadHook;
use crate::issues::codes::{
    IssueError, IssueResult, ISSUE_COLLEAGUE_TASK_NOT_FOUND, ISSUE_COLLEAGUE_TRANSITION,
};
use crate::issues::model::Phase;
use crate::issues::rows;
use crate::issues::sync_shared::todo::{ensure_writable, WriteKind};
use rusqlite::Connection;

/// 开始做还是撤回开始。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMark {
    Start,
    Unstart,
}

fn denied(message: &str) -> IssueError {
    IssueError::new(ISSUE_COLLEAGUE_TRANSITION, message)
}

/// 这一行能不能点「开始做」：本机任务还开着（`phase` 为 Open，关掉的不行）、本人是接收方、
/// 远端状态在 [`status::STARTABLE`] 里、还没开始。
pub fn may_start(row: &TaskRow, phase: Phase) -> bool {
    phase == Phase::Open
        && row.info.role == ROLE_ASSIGNEE
        && status::STARTABLE.contains(&row.info.status.as_str())
        && row.info.started_at.is_none()
}

/// 按 share 改本机开始标记，返回映射到的任务 id。重复「撤回开始」幂等（没标记时什么都不改、不调钩子）。
pub fn mark(
    conn: &Connection,
    share_uuid: &str,
    which: StartMark,
    hook: &dyn ColleagueUploadHook,
    now: i64,
) -> IssueResult<String> {
    let row = store::by_share(conn, share_uuid)?
        .ok_or_else(|| IssueError::new(ISSUE_COLLEAGUE_TASK_NOT_FOUND, "本机没有这条派任务"))?;
    if row.info.role != ROLE_ASSIGNEE {
        return Err(denied("只有接收方能开始做"));
    }
    ensure_writable(conn, &row.issue_id, WriteKind::Execution)?;
    let value = match which {
        StartMark::Start if !may_start(&row, rows::get(conn, &row.issue_id, now)?.record.phase) => {
            return Err(denied("当前状态下不能开始做"));
        }
        StartMark::Start => Some(now),
        StartMark::Unstart => None,
    };
    if store::set_started(conn, &row.issue_id, value, now)? {
        hook.mark_now(conn, &row.issue_id);
    }
    Ok(row.issue_id)
}
