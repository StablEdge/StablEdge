//! 开跑：`agent_send_message` 带 `schedule_run_id` 发定时轮时的宿主侧核对与 claimed → running。
//!
//! - 核对（[`authorize`]）在 `prepare_turn_request` 里、登记宿主 turn 之前做：运行必须是
//!   claimed、租约归本进程、执行对话就是这次发送的对话，否则 `THREAD_SCHEDULE_RUN_NOT_CLAIMED`。
//!   命令据返回的运行把本轮的无人值守开关与权限档改成定时项登记时的值，不信前端传来的。
//! - 开跑（[`start`]）在单飞登记成功之后做：这一轮确实发出去了才转 running，租约从此刻重新计，
//!   `started_at` 改成实际开跑时刻；对话忙（`THREAD_STREAM_ACTIVE`）时运行留在 claimed，
//!   由前端稍后重发或以 `released` 放回。

use rusqlite::Connection;

use super::codes::THREAD_SCHEDULE_RUN_NOT_CLAIMED;
use super::delivery::{immediate, is_late, lease_until, sync_schedule};
use super::dto::run_changed;
use super::events::{Applied, Changes};
use super::store_lease::{self, Start};
use super::store_run;
use super::types::ScheduleError;
use super::vocab::{RUN_STATUS_CLAIMED, RUN_STATUS_RUNNING};

/// 这次发送可以作为运行 `run_id` 的定时轮发出：返回定时项登记时的权限档。
pub(crate) fn authorize(
    conn: &Connection,
    run_id: &str,
    thread_id: &str,
    owner: &str,
) -> Result<String, ScheduleError> {
    store_run::get(conn, run_id)?
        .filter(|run| {
            run.status == RUN_STATUS_CLAIMED
                && run.lease_owner.as_deref() == Some(owner)
                && run.exec_thread_id.as_deref() == Some(thread_id)
        })
        .map(|run| run.permission_profile)
        .ok_or_else(|| {
            ScheduleError::new(
                THREAD_SCHEDULE_RUN_NOT_CLAIMED,
                format!("run {run_id} is not claimed by this process for thread {thread_id}"),
            )
        })
}

/// claimed → running。返回是否转成（核对之后租约被回收、或重复调用时为 false，不报错）。
pub(crate) fn start(
    conn: &Connection,
    run_id: &str,
    thread_id: &str,
    owner: &str,
    now_ms: i64,
) -> Result<Applied<bool>, ScheduleError> {
    let tx = immediate(conn)?;
    let Some(run) = store_run::get(&tx, run_id)? else {
        return Ok(Applied::quiet(false));
    };
    let start = Start {
        owner,
        exec_thread_id: thread_id,
        until_ms: lease_until(now_ms),
        started_at: now_ms,
        late: is_late(run.due_at, now_ms),
    };
    if !store_lease::start(&tx, run_id, &start)? {
        return Ok(Applied::quiet(false));
    }
    let mut changes = Changes::default();
    if let Some(running) = store_run::get(&tx, run_id)? {
        sync_schedule(&tx, &running, RUN_STATUS_RUNNING, &mut changes)?;
        changes.runs.push(run_changed(&running));
    }
    tx.commit()?;
    Ok(Applied {
        value: true,
        changes,
    })
}

#[cfg(test)]
#[path = "run_start_tests.rs"]
mod tests;
