//! 记忆路由的库访问（Q-286）：读、搜、取借连接池并发执行；写进单写队列逐个执行。
//!
//! 原来每个请求都在 `spawn_blocking` 里现开一次 `open_user_db`，再查一遍旧版 Markdown 导入；
//! 冲高时一次开库平均 4.3 s。现在：
//! - 连接一律经 [`with_user_db_as`] 借用，闭包不改连接级状态（不写 PRAGMA、不 ATTACH）；
//! - 旧版导入每个 `user_root` 每个进程只查一次（导入本身另有 `legacy_once` 持久标记）。

use super::constants::{
    MEMORY_HOST_BUSY, MEMORY_IMPORT_FAILED, MEMORY_INTERNAL_TASK_FAILED,
    MEMORY_STORAGE_UNAVAILABLE, MEMORY_WRITE_QUEUE_CAPACITY, MEMORY_WRITE_QUEUE_WAIT,
};
use super::write_queue::{QueueError, WriteQueue};
use super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::memory::import_legacy_markdown;
use crate::storage::db::user_db_pool::with_user_db_as;
use rusqlite::Connection;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

static WRITE_QUEUE: LazyLock<WriteQueue> =
    LazyLock::new(|| WriteQueue::start(MEMORY_WRITE_QUEUE_CAPACITY));

static LEGACY_IMPORTED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Default::default);

/// 只读操作：借连接池的连接并发执行，不进写入队列。
pub(super) async fn run_memory_read<T, F>(
    state: &SecurityState,
    operation: F,
) -> Result<T, SecurityError>
where
    T: Send + 'static,
    F: FnOnce(&mut Connection) -> Result<T, SecurityError> + Send + 'static,
{
    let user_root = state.user_root();
    tokio::task::spawn_blocking(move || with_memory_db(&user_root, operation))
        .await
        .map_err(|error| {
            tracing::error!(error = %error, "memory blocking task failed");
            SecurityError::SandboxExecution(MEMORY_INTERNAL_TASK_FAILED.to_string())
        })?
}

/// 写操作：进单写队列，排到后借连接执行；排不上或排到时已过截止时间回 `MEMORY_HOST_BUSY`。
pub(super) async fn run_memory_write<T, F>(
    state: &SecurityState,
    operation: F,
) -> Result<T, SecurityError>
where
    T: Send + 'static,
    F: FnOnce(&mut Connection) -> Result<T, SecurityError> + Send + 'static,
{
    let user_root = state.user_root();
    let queued = WRITE_QUEUE
        .submit(MEMORY_WRITE_QUEUE_WAIT, move || {
            with_memory_db(&user_root, operation)
        })
        .await;
    match queued {
        Ok(result) => result,
        Err(QueueError::Busy) => Err(SecurityError::Busy(format!(
            "{MEMORY_HOST_BUSY}: memory writes are backed up; nothing was written, retry once later"
        ))),
        Err(QueueError::Lost) => {
            tracing::error!("memory write job lost");
            Err(SecurityError::SandboxExecution(
                MEMORY_INTERNAL_TASK_FAILED.to_string(),
            ))
        }
    }
}

fn with_memory_db<T, F>(user_root: &Path, operation: F) -> Result<T, SecurityError>
where
    F: FnOnce(&mut Connection) -> Result<T, SecurityError>,
{
    with_user_db_as(
        user_root,
        |conn| {
            ensure_legacy_imported(conn, user_root)?;
            operation(conn)
        },
        |error| {
            tracing::error!(error = %error, "open user.db for memory failed");
            SecurityError::Validation(MEMORY_STORAGE_UNAVAILABLE.to_string())
        },
    )
}

/// 并发的首批请求可能各导一次：导入自带持久的 `legacy_once` 标记，重复调用无副作用。
fn ensure_legacy_imported(conn: &Connection, user_root: &Path) -> Result<(), SecurityError> {
    if imported_roots().contains(user_root) {
        return Ok(());
    }
    import_legacy_markdown(conn, user_root).map_err(|error| {
        tracing::error!(error = %error, "legacy memory import failed");
        SecurityError::Validation(MEMORY_IMPORT_FAILED.to_string())
    })?;
    imported_roots().insert(user_root.to_path_buf());
    Ok(())
}

fn imported_roots() -> MutexGuard<'static, HashSet<PathBuf>> {
    LEGACY_IMPORTED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_import_is_checked_once_per_root() {
        let root = tempfile::tempdir().unwrap();
        assert!(!imported_roots().contains(root.path()));
        let first = with_memory_db(root.path(), |_| Ok::<_, SecurityError>(1)).unwrap();
        assert!(imported_roots().contains(root.path()));
        let second = with_memory_db(root.path(), |_| Ok::<_, SecurityError>(2)).unwrap();
        assert_eq!((first, second), (1, 2));
        crate::storage::db::user_db_pool::evict(root.path());
    }

    #[test]
    fn failing_operation_surfaces_its_own_error() {
        let root = tempfile::tempdir().unwrap();
        let error = with_memory_db(root.path(), |_| {
            Err::<(), _>(SecurityError::Validation("MEMORY_TEXT_INVALID".into()))
        })
        .unwrap_err();
        assert!(error.to_string().contains("MEMORY_TEXT_INVALID"));
        crate::storage::db::user_db_pool::evict(root.path());
    }
}
