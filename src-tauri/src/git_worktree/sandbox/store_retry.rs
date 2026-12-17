//! 沙箱记录写入撞上 `database is locked` 时的退避重试。
//!
//! `with_db` 每次开一个新连接、单条语句自动提交，已经走 `busy_timeout`（8 秒）等锁；
//! 仍然拿不到说明别的连接持锁超过这段时间（大会话整段保存等）。这里在它外面按
//! [`BUSY_RETRY_MAX_ATTEMPTS`] / [`BUSY_RETRY_BASE_DELAY`] 整体重做，退避用异步休眠，
//! 不占网关线程。重试用尽由调用方决定留下可对账的状态（见 `reconcile.rs`）。

use std::path::Path;
use std::time::Duration;

use rusqlite::Connection;

use crate::storage::db::busy::{is_busy, BUSY_RETRY_BASE_DELAY, BUSY_RETRY_MAX_ATTEMPTS};

use super::super::WorktreeError;
use super::ERROR_STORE_FAILED;

/// 归还时查槽位记录（作用域 → 仓库键）。
pub(super) const STEP_SLOT_LOOKUP: &str = "slot_lookup";
/// 归还时把槽位记为 held / 空闲。
pub(super) const STEP_SLOT_RECORD: &str = "slot_record";
/// 读集成分支的待解决合并。
pub(super) const STEP_PENDING_READ: &str = "pending_read";
/// 对账读写。
pub(super) const STEP_RECONCILE: &str = "reconcile";

/// 重试次数与第一次退避（之后每次翻倍）。
#[derive(Debug, Clone, Copy)]
pub(super) struct BusyRetry {
    pub attempts: u32,
    pub base_delay: Duration,
}

/// 与 user.db 其他写路径同一组常量（`storage/db/busy.rs`）：每次尝试本身已等满 busy_timeout，
/// 3 次合计最多约 24 秒，仍短于 sidecar 等 `/secure/sandbox/release` 的 150 秒。
pub(super) const STORE_RETRY: BusyRetry = BusyRetry {
    attempts: BUSY_RETRY_MAX_ATTEMPTS,
    base_delay: BUSY_RETRY_BASE_DELAY,
};

fn attempt<T>(
    user_root: &Path,
    step: &'static str,
    f: &mut impl FnMut(&Connection) -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    #[cfg(test)]
    {
        if injected::take(user_root, step) {
            return Err(injected::busy());
        }
    }
    let _ = step;
    let conn = crate::storage::db::open_user_db(user_root)?;
    f(&conn)
}

/// 同 `with_db`，锁争用时按 [`STORE_RETRY`] 退避重做。`f` 必须可整体重做（单条语句或幂等的几条）。
pub(super) async fn with_db_retry<T>(
    user_root: &Path,
    step: &'static str,
    f: impl FnMut(&Connection) -> rusqlite::Result<T>,
) -> Result<T, WorktreeError> {
    with_db_retry_by(user_root, step, STORE_RETRY, f).await
}

pub(super) async fn with_db_retry_by<T>(
    user_root: &Path,
    step: &'static str,
    policy: BusyRetry,
    mut f: impl FnMut(&Connection) -> rusqlite::Result<T>,
) -> Result<T, WorktreeError> {
    let mut tried = 1;
    loop {
        match attempt(user_root, step, &mut f) {
            Err(error) if is_busy(&error) && tried < policy.attempts => {
                tracing::warn!(
                    step,
                    tried,
                    attempts = policy.attempts,
                    "sandbox store busy; retrying"
                );
                tokio::time::sleep(policy.base_delay * (1_u32 << (tried - 1))).await;
                tried += 1;
            }
            result => {
                return result.map_err(|e| {
                    WorktreeError::new(
                        ERROR_STORE_FAILED,
                        format!("沙箱记录读写失败（{step}）: {e}"),
                    )
                })
            }
        }
    }
}

/// 日志里的分支短名：`stabledge/<对话短 id>/<名字>` 取名字，老调用的 `stabledge/<tag-id>` 取后半段。
pub(super) fn branch_short(branch: &str) -> &str {
    let rest = branch
        .strip_prefix(super::super::BRANCH_PREFIX)
        .unwrap_or(branch);
    rest.split_once('/').map_or(rest, |(_, name)| name)
}

/// 测试注入：让某个 user_root 上某一步接下来的 n 次尝试直接返回 `SQLITE_BUSY`。
#[cfg(test)]
pub(super) mod injected {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::{Mutex, OnceLock};

    type Faults = Mutex<HashMap<(PathBuf, &'static str), u32>>;

    fn faults() -> &'static Faults {
        static FAULTS: OnceLock<Faults> = OnceLock::new();
        FAULTS.get_or_init(Default::default)
    }

    pub(in super::super) fn inject_busy(user_root: &Path, step: &'static str, times: u32) {
        faults()
            .lock()
            .unwrap()
            .insert((user_root.to_path_buf(), step), times);
    }

    /// 还剩几次没用掉。
    pub(in super::super) fn remaining(user_root: &Path, step: &'static str) -> u32 {
        faults()
            .lock()
            .unwrap()
            .get(&(user_root.to_path_buf(), step))
            .copied()
            .unwrap_or_default()
    }

    pub(super) fn take(user_root: &Path, step: &'static str) -> bool {
        let mut faults = faults().lock().unwrap();
        match faults.get_mut(&(user_root.to_path_buf(), step)) {
            Some(left) if *left > 0 => {
                *left -= 1;
                true
            }
            _ => false,
        }
    }

    pub(super) fn busy() -> rusqlite::Error {
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
            Some("database is locked".into()),
        )
    }
}
