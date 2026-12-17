//! 派发前「释放孤儿租约」：尽力而为的清理，失败不阻断派发。
//!
//! 放在主事务之前、单独一个 IMMEDIATE 短事务里做：事务开头就拿写锁，不会再出现
//! 延迟事务先读后写、升级写锁时直接返回 `SQLITE_BUSY_SNAPSHOT`（不走 busy_timeout）的情况；
//! 等满 busy_timeout 仍拿不到锁时按 `storage/db/busy.rs` 同一组常量退避重做，用尽只记 warn。

use rusqlite::{params, Connection, Transaction, TransactionBehavior};

use super::{SubagentStateRequest, RUN_OWNER_SEPARATOR};
use crate::storage::db::busy::{
    is_busy, retry_on_busy_with, BUSY_RETRY_BASE_DELAY, BUSY_RETRY_MAX_ATTEMPTS,
};

/// 释放不属于当前 sidecar 进程的租约：进程崩溃或重启后，旧进程的子代理已不在跑，
/// 但租约要等 2 小时才过期，期间 list 显示运行中、reset 被拒、acquire 拿不到。
/// 不按过期时间清扫：没有续租，同一进程里跑超过 2 小时的活子代理不能被误判。
fn release_once(
    conn: &Connection,
    request: &SubagentStateRequest,
    now: i64,
) -> rusqlite::Result<usize> {
    #[cfg(test)]
    {
        if forced::take() {
            return Err(forced::busy());
        }
    }
    let prefix = format!("{}{RUN_OWNER_SEPARATOR}", request.owner_epoch);
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let released = tx.execute(
        "UPDATE subagent_instance
         SET status = 'failed', active_run_id = NULL, lease_until = NULL, updated_at = ?3
         WHERE parent_thread_id = ?1 AND active_run_id IS NOT NULL
           AND substr(active_run_id, 1, length(?2)) <> ?2",
        params![request.parent_thread_id, prefix, now],
    )?;
    tx.commit()?;
    Ok(released)
}

/// 释放孤儿租约，返回释放了几条。锁争用重试用尽或其他错误都只记 warn、返回 0：
/// 旧租约留到下次请求再清，这次派发照常进行。旧 sidecar（没有 `owner_epoch`）不清扫。
pub(super) fn release_orphaned_leases(
    conn: &Connection,
    request: &SubagentStateRequest,
    now: i64,
) -> usize {
    if request.owner_epoch.is_empty() {
        return 0;
    }
    let result = retry_on_busy_with(BUSY_RETRY_MAX_ATTEMPTS, BUSY_RETRY_BASE_DELAY, || {
        release_once(conn, request, now)
    });
    match result {
        Ok(released) => released,
        Err(error) => {
            tracing::warn!(
                %error,
                busy = is_busy(&error),
                attempts = BUSY_RETRY_MAX_ATTEMPTS,
                "subagent orphaned leases not released; dispatch continues"
            );
            0
        }
    }
}

/// 测试注入：本线程接下来 n 次清扫直接返回 `SQLITE_BUSY`（测试里 `execute` 在调用线程上同步跑）。
#[cfg(test)]
pub(super) mod forced {
    use std::cell::Cell;

    thread_local! {
        static LEFT: Cell<u32> = const { Cell::new(0) };
    }

    pub(in super::super) fn busy_times(times: u32) {
        LEFT.with(|left| left.set(times));
    }

    pub(in super::super) fn remaining() -> u32 {
        LEFT.with(Cell::get)
    }

    pub(super) fn take() -> bool {
        LEFT.with(|left| {
            let n = left.get();
            left.set(n.saturating_sub(1));
            n > 0
        })
    }

    pub(super) fn busy() -> rusqlite::Error {
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
            Some("database is locked".into()),
        )
    }
}
