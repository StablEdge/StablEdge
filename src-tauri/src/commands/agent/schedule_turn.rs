//! `agent_send_message` 的定时轮（`system_origin = scheduled_task`，带 `schedule_run_id`）。
//!
//! - [`authorize`]：`prepare_turn_request` 一开头、登记宿主 turn 之前核对认领（claimed、租约归
//!   本进程、执行对话就是这次发送的对话），并把无人值守开关与权限档改成定时项登记时的值：
//!   安全闸门读的是 turn 表里的权限档，不能信前端传来的。没认领到报
//!   `THREAD_SCHEDULE_RUN_NOT_CLAIMED`（前端丢掉本地认领，不再结算）。
//! - [`mark_running`]：单飞登记成功后（`turn_registry::desktop_turn_end`）把运行转 running 并广播
//!   `thread_schedule_run_changed`；失败只记日志，不打断这一轮（运行留在 claimed，前端照常结算
//!   failed / cancelled，或由租约过期回收）。先标记这条流是定时轮（`host::delivery`）。
//!
//! 规则在 [`crate::task_sched::thread::run_start`]。

use rusqlite::Connection;

use crate::commands::error::{CommandResult, SerializableError};
use crate::state::AppState;
use crate::task_sched::thread::codes::SCHEDULE_STORE_FAILED;
use crate::task_sched::thread::events::notify;
use crate::task_sched::thread::run_start;
use crate::task_sched::thread::tick::process_lease_owner;
use crate::task_sched::thread::types::ScheduleError;

use super::request::SendMessageRequest;

fn store_failed(error: impl std::fmt::Display) -> SerializableError {
    SerializableError::retryable(SCHEDULE_STORE_FAILED, error.to_string())
}

fn schedule_err(error: ScheduleError) -> SerializableError {
    if error.retryable() {
        SerializableError::retryable(error.code, error.message)
    } else {
        SerializableError::new(error.code, error.message)
    }
}

async fn on_user_db<T: Send + 'static>(
    state: &AppState,
    run: impl FnOnce(&Connection) -> Result<T, ScheduleError> + Send + 'static,
) -> CommandResult<T> {
    let user_root = state.user_root();
    tokio::task::spawn_blocking(move || {
        let conn = crate::storage::db::open_user_db(&user_root).map_err(store_failed)?;
        run(&conn).map_err(schedule_err)
    })
    .await
    .map_err(store_failed)?
}

/// 定时轮核对认领并改用登记的权限档；普通轮（不带 `schedule_run_id`）原样放行。
pub(super) async fn authorize(
    state: &AppState,
    request: &mut SendMessageRequest,
) -> CommandResult<()> {
    let Some(run_id) = request.checked_schedule_run_id()? else {
        return Ok(());
    };
    let thread_id = request.thread_id.clone();
    let profile = on_user_db(state, move |conn| {
        run_start::authorize(conn, &run_id, &thread_id, process_lease_owner())
    })
    .await?;
    if request.unattended_profile.as_deref() != Some(profile.as_str()) {
        tracing::warn!(
            thread_id = %request.thread_id,
            requested = ?request.unattended_profile,
            registered = %profile,
            "scheduled turn profile overridden by the registered one"
        );
    }
    request.unattended = Some(true);
    request.unattended_profile = Some(profile);
    Ok(())
}

/// 定时轮真正发出：claimed → running（普通轮什么也不做）。
pub(super) async fn mark_running(state: &AppState, request: &SendMessageRequest) {
    let Ok(Some(run_id)) = request.checked_schedule_run_id() else {
        return;
    };
    // 这条流结束时不发轮次完成 / 失败提醒，只发结算时的定时轮提醒（超时中止也一样）。
    crate::host::delivery::scheduled_turn_started(&run_id, &request.stream_id);
    let thread_id = request.thread_id.clone();
    let started = on_user_db(state, move |conn| {
        let now_ms = chrono::Utc::now().timestamp_millis();
        run_start::start(conn, &run_id, &thread_id, process_lease_owner(), now_ms)
    })
    .await;
    match started {
        Ok(applied) if applied.value => notify(&applied.changes),
        Ok(_) => tracing::warn!(
            thread_id = %request.thread_id,
            "scheduled run was no longer claimed when its turn started"
        ),
        Err(error) => tracing::warn!(
            thread_id = %request.thread_id,
            code = %error.code,
            "scheduled run could not be marked running"
        ),
    }
}
