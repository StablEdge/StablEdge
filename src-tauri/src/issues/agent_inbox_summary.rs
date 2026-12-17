//! Agent 待办计数（0.4.7 P7）：给 sidecar 的 head `inbox` 键用，只回两个数，不带条目内容。
//!
//! - 待接受：本机「待接入」里还没处理的条数（所有来源，按 `issue_intake.state = 'pending'`）。
//! - 逾期：进行中、截止时间早于现在的本机任务数。
//!
//! 外部任务的会话不给（[`guard_local_session`]，查不清也按外部拒绝）：不让外部正文借 Agent 知道本人
//! 别的任务。

use super::codes::{IssueError, IssueResult, ISSUE_AGENT_INBOX_DENIED};
use super::constants::OVERDUE_COUNT_SQL;
use super::exec_cap::external_session_blocking;
use super::intake::store as intake_store;
use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::Path;

/// `/secure/issue/inbox/summary` 的回包。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct InboxSummary {
    pub pending_accept: u32,
    pub overdue: u32,
}

/// 读两个计数；`now` 是毫秒时间戳。
pub fn summary(conn: &Connection, now: i64) -> IssueResult<InboxSummary> {
    let overdue: i64 = conn.query_row(OVERDUE_COUNT_SQL, params![now], |row| row.get(0))?;
    Ok(InboxSummary {
        pending_accept: intake_store::pending_count(conn)?,
        overdue: u32::try_from(overdue).unwrap_or(u32::MAX),
    })
}

/// 只放行本人自己的会话：外部任务的会话（任何封顶，含查不清）回 `ISSUE_AGENT_INBOX_DENIED`。
/// 阻塞调用（要查任务库），路由里放进 `spawn_blocking`。
pub fn guard_local_session(
    user_root: &Path,
    thread: &str,
    message: &'static str,
) -> IssueResult<()> {
    if external_session_blocking(user_root, Some(thread)) {
        return Err(IssueError::new(ISSUE_AGENT_INBOX_DENIED, message));
    }
    Ok(())
}
