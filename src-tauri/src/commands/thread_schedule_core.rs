//! 对话定时的宿主核心：列表、取消、删除、暂停 / 恢复、运行记录分页与标已读，以及写操作共用的
//! 「账号写锁 + 与对话删除串行 + 广播」。图形版命令（[`super::thread_schedule`]，只在 GUI 宿主编译）
//! 和终端桥（`tui_bridge::manage::sync`）共用；投递一侧（pending / claim / settle）按窗口归属，
//! 只在图形版命令里。规则在 [`crate::task_sched::thread`]。

use rusqlite::Connection;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::state::{AccountScopeToken, AppState};
use crate::task_sched::thread::codes::SCHEDULE_STORE_FAILED;
use crate::task_sched::thread::events::{notify, Applied};
use crate::task_sched::thread::types::{RunsPage, ScheduleError, ThreadScheduleDto};
use crate::task_sched::thread::{inbox, lifecycle, service};

/// 账号写锁里记的操作名（沿用图形版命令名）。
mod ops {
    pub const CANCEL: &str = "thread_schedule_cancel";
    pub const DELETE: &str = "thread_schedule_delete";
    pub const SET_PAUSED: &str = "thread_schedule_set_paused";
    pub const MARK_READ: &str = "thread_schedule_mark_read";
}

/// 只有存储失败可以重试；规则类错误原样带码返回。
pub(crate) fn command_err(error: ScheduleError) -> SerializableError {
    if error.retryable() {
        SerializableError::retryable(error.code, error.message)
    } else {
        SerializableError::new(error.code, error.message)
    }
}

/// 在阻塞线程池里开用户库执行一次。
pub(crate) async fn with_db<T: Send + 'static>(
    state: &AppState,
    run: impl FnOnce(&Connection) -> Result<T, ScheduleError> + Send + 'static,
) -> CommandResult<T> {
    let user_root = state.user_root();
    tokio::task::spawn_blocking(move || {
        let conn = crate::storage::db::open_user_db(&user_root).map_err(|error| {
            SerializableError::retryable(SCHEDULE_STORE_FAILED, error.to_string())
        })?;
        run(&conn).map_err(command_err)
    })
    .await
    .map_err(|error| SerializableError::retryable(SCHEDULE_STORE_FAILED, error.to_string()))?
}

/// 写操作共用：校验账号作用域、与对话删除串行、执行并广播。
pub(crate) async fn write<T: Send + 'static>(
    state: &AppState,
    scope_token: &AccountScopeToken,
    operation: &'static str,
    run: impl FnOnce(&Connection) -> Result<Applied<T>, ScheduleError> + Send + 'static,
) -> CommandResult<T> {
    let _scope_guard = account_write_guard(state, scope_token, operation).await?;
    let _index_guard = state.conversations_index_lock.lock().await;
    let applied = with_db(state, run).await?;
    notify(&applied.changes);
    Ok(applied.value)
}

pub(crate) fn now() -> chrono::DateTime<chrono::Utc> {
    chrono::Utc::now()
}

/// 定时项列表：`thread_id` 为空列出全部；`include_inactive = false` 给 active 与 paused，
/// `true` 再加上 cancelled。按 `next_due_at` 升序（无下次时间的排最后）。
pub async fn list(
    state: &AppState,
    thread_id: Option<String>,
    include_inactive: bool,
) -> CommandResult<Vec<ThreadScheduleDto>> {
    with_db(state, move |conn| {
        service::list(conn, thread_id.as_deref(), include_inactive, now())
    })
    .await
}

/// 取消一个定时项（不限所属对话）；已取消 / 不存在都按成功处理（幂等）。
pub async fn cancel(state: &AppState, token: &AccountScopeToken, id: String) -> CommandResult<()> {
    write(state, token, ops::CANCEL, move |conn| {
        lifecycle::cancel(conn, &id, now())
    })
    .await
}

/// 删除一个定时项（不限所属对话与状态）：连同它名下的运行记录一起删，对话消息不动。
pub async fn delete(state: &AppState, token: &AccountScopeToken, id: String) -> CommandResult<()> {
    write(state, token, ops::DELETE, move |conn| {
        lifecycle::delete(conn, &id)
    })
    .await
}

/// 暂停 / 恢复一个定时项（幂等）。已取消或不存在返回 `SCHEDULE_NOT_FOUND`。
pub async fn set_paused(
    state: &AppState,
    token: &AccountScopeToken,
    id: String,
    paused: bool,
) -> CommandResult<ThreadScheduleDto> {
    write(state, token, ops::SET_PAUSED, move |conn| {
        lifecycle::set_paused(conn, &id, paused, now())
    })
    .await
}

/// 运行记录分页（收件箱）：按 `due_at` 降序，`before` 为上一页的 `next_before`。
pub async fn runs_page(
    state: &AppState,
    unread_only: bool,
    limit: u32,
    before: Option<i64>,
) -> CommandResult<RunsPage> {
    with_db(state, move |conn| {
        inbox::runs_page(conn, unread_only, limit, before)
    })
    .await
}

/// 标为已读；`run_ids` 为空表示全部。返回实际改动的条数。
pub async fn mark_read(
    state: &AppState,
    token: &AccountScopeToken,
    run_ids: Vec<String>,
) -> CommandResult<u32> {
    write(state, token, ops::MARK_READ, move |conn| {
        inbox::mark_read(conn, &run_ids)
    })
    .await
}

#[cfg(test)]
#[path = "thread_schedule_core_tests.rs"]
mod tests;
