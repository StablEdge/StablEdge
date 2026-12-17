//! 对话定时的 tick：与任务中心同间隔（[`TICK_INTERVAL_SECS`]），自己一条后台循环，由
//! `task_sched::scheduler::start` 一行拉起。每次在一个 IMMEDIATE 事务里依次做：中断恢复 →
//! 绝对单次重算 → 触发到期项 → 保留策略；提交后广播。
//!
//! 中断恢复看租约：claimed / running 的持有者不是本进程（[`process_lease_owner`]）就是上一个
//! 进程留下的；是本进程但租约已过期（认领窗口重载 / 崩溃、没来得及结算）的同样处理。两者都记
//! failed + `THREAD_SCHEDULE_RUN_INTERRUPTED`，不重跑。认领时把本进程写进 `lease_owner`，所以
//! 恢复可以每个 tick 都跑，不会误伤本进程租约内正在跑的记录。

use std::sync::OnceLock;
use std::time::Duration;

use rusqlite::{Connection, Transaction, TransactionBehavior};

use super::constants::{MS_PER_DAY, THREAD_SCHEDULE_RUN_RETENTION_DAYS};
use super::dto::run_changed;
use super::events::{notify, Changes};
use super::store;
use super::store_run;
use super::trigger::{fire, recompute_wall_clock};
use super::vocab::RUN_STATUS_FAILED;
use crate::commands::scope_guard::account_write_guard;
use crate::task_sched::constants::TICK_INTERVAL_SECS;

/// tick 持账号写锁时报给 scope guard 的操作名。
const TICK_OPERATION: &str = "thread_schedule_tick";

/// 本进程的租约持有者标识（进程内固定，重启即变）。
pub(crate) fn process_lease_owner() -> &'static str {
    static OWNER: OnceLock<String> = OnceLock::new();
    OWNER.get_or_init(|| uuid::Uuid::new_v4().simple().to_string())
}

/// `AppState` 注册后拉起（常驻后台任务，随进程退出）。启动后先跑一次，覆盖「启动时重算 / 恢复」。
/// `AppState` 经宿主接口取：图形版由任务中心调度器拉起，纯终端宿主单独拉起。
pub fn start() {
    crate::runtime::spawn_background(async move {
        loop {
            run_once().await;
            tokio::time::sleep(Duration::from_secs(TICK_INTERVAL_SECS)).await;
        }
    });
}

async fn run_once() {
    let state = crate::host::app_state();
    // 未登录或账号切换中：没有可写的 user.db，本 tick 跳过。
    let Some(scope_token) = state.issue_account_scope_token() else {
        return;
    };
    let Ok(_scope_guard) = account_write_guard(state, &scope_token, TICK_OPERATION).await else {
        return;
    };
    let user_root = state.user_root();
    let outcome = tokio::task::spawn_blocking(move || {
        // 每个 tick 都要开库，借池里的连接；tick_once 出错时事务已回滚，连接不在事务里才会归还。
        crate::storage::db::user_db_pool::with_user_db(&user_root, |conn| {
            tick_once(
                conn,
                process_lease_owner(),
                chrono::Utc::now().timestamp_millis(),
            )
        })
    })
    .await;
    match outcome {
        Ok(Ok(changes)) => notify(&changes),
        Ok(Err(error)) => tracing::warn!(%error, "thread_schedule.tick_failed"),
        Err(error) => tracing::warn!(%error, "thread_schedule.tick_join_failed"),
    }
}

/// 一次 tick 的全部写入（纯库操作，单测直接调用）。
pub(crate) fn tick_once(
    conn: &Connection,
    process_owner: &str,
    now_ms: i64,
) -> rusqlite::Result<Changes> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let mut changes = Changes::default();
    for run in store_run::recover_interrupted(&tx, process_owner, now_ms)? {
        store::sync_last_run_status(&tx, &run.schedule_id, run.due_at, RUN_STATUS_FAILED)?;
        changes.runs.push(run_changed(&run));
    }
    changes.extend(recompute_wall_clock(&tx, now_ms)?);
    for row in store::due(&tx, now_ms)? {
        changes.extend(fire(&tx, &row, now_ms)?);
    }
    store_run::prune(&tx, now_ms)?;
    store::prune_cancelled(
        &tx,
        now_ms - THREAD_SCHEDULE_RUN_RETENTION_DAYS * MS_PER_DAY,
    )?;
    tx.commit()?;
    Ok(changes)
}

#[cfg(test)]
#[path = "tick_tests.rs"]
mod tests;
