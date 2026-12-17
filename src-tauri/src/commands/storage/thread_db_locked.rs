//! 对话正文写入的开库与加锁顺序。
//!
//! 开库要做迁移校验和 legacy 导入检查，写入争用时可能等满 busy_timeout；放在
//! `conversations_index_lock` 里会让所有对话的保存排队等这一次开库。所以顺序是：
//! 账号读锁 → 作用域校验 → 开库 → 对话写锁 → 复核作用域与开库目录 → 写入。
//!
//! 账号读锁全程持有：账号切换、重置、数据找回都要先拿写锁，开库目录不会在中途换账号。
//! 锁内复核保留原语义（维护窗口、令牌失效按原错误码拒绝）；复核失败时连接直接丢弃，不写入。
//!
//! 连接从 `user_db_pool` 借（Q-286：每次保存都新开库，大库上单次 300～900ms）。只有 `f` 返回 Ok 才放回池；
//! 复核失败、`f` 出错时连接关掉。丢弃的连接不会属于别的账号：池按 `user_root/user.db` 分开存放。

use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::storage::db::user_db_pool::{self, PooledUserDb};

use super::thread_db;
use super::types::thread_err;
use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::{require_current_scope, SCOPE_STALE};
use crate::state::{AccountScopeToken, AppState};

const OPEN_OP: &str = "thread_db.open_user_db";
const IMPORT_LEGACY_OP: &str = "thread_db.import_legacy";
const LEGACY_KIND: &str = "conversations";

/// 打开 `user.db` 并确保旧 JSON 会话已导入（每个目录只做一次）。阻塞调用。
pub(super) fn open_thread_conn(
    user_root: &Path,
    conversations_dir: &Path,
) -> CommandResult<PooledUserDb> {
    let conn = user_db_pool::checkout(user_root).map_err(|e| thread_err(OPEN_OP, e))?;
    crate::storage::legacy_once::run(LEGACY_KIND, conversations_dir, || {
        thread_db::ensure_legacy_imported(&conn, conversations_dir)?;
        crate::recall::conversation::mark_index_incomplete(user_root);
        Ok::<(), rusqlite::Error>(())
    })
    .map_err(|e| thread_err(IMPORT_LEGACY_OP, e))?;
    Ok(conn)
}

/// 在 blocking pool 里开库，避免占住 async runtime 的工作线程。
pub(super) async fn open_thread_conn_blocking(
    user_root: PathBuf,
    conversations_dir: PathBuf,
    join_op: &'static str,
) -> CommandResult<PooledUserDb> {
    tokio::task::spawn_blocking(move || open_thread_conn(&user_root, &conversations_dir))
        .await
        .map_err(|e| thread_err(join_op, e))?
}

/// 账号作用域内的对话正文写入：开库在 `conversations_index_lock` 之外，写入在锁内。
pub(super) async fn with_thread_db_locked<T, F>(
    state: &AppState,
    scope_token: Option<&AccountScopeToken>,
    operation: &'static str,
    join_op: &'static str,
    f: F,
) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&Connection) -> CommandResult<T> + Send + 'static,
{
    let _scope_guard = state.account_scope_write_lock.read().await;
    require_current_scope(state, scope_token, operation)?;
    let user_root = state.user_root();
    let conn =
        open_thread_conn_blocking(user_root.clone(), state.conversations_dir(), join_op).await?;
    let verify = || {
        require_current_scope(state, scope_token, operation)?;
        ensure_same_root(&user_root, &state.user_root(), operation)
    };
    run_locked(conn, &state.conversations_index_lock, verify, join_op, f).await
}

/// 拿到对话写锁后先复核，再把连接交给 `f`；复核失败时连接随返回值一起丢弃。
pub(super) async fn run_locked<T, F, V>(
    conn: PooledUserDb,
    index_lock: &tokio::sync::Mutex<()>,
    verify: V,
    join_op: &'static str,
    f: F,
) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&Connection) -> CommandResult<T> + Send + 'static,
    V: FnOnce() -> CommandResult<()>,
{
    let _index_guard = index_lock.lock().await;
    verify()?;
    tokio::task::spawn_blocking(move || conn.run(|conn| f(conn)))
        .await
        .map_err(|e| thread_err(join_op, e))?
}

/// 开库时的用户目录必须仍是当前账号的目录，否则这条连接属于别的账号。
pub(super) fn ensure_same_root(
    opened: &Path,
    current: &Path,
    operation: &'static str,
) -> CommandResult<()> {
    if opened == current {
        return Ok(());
    }
    tracing::warn!(operation, "user root changed between open and write");
    Err(SerializableError::new(
        SCOPE_STALE,
        format!("写入所属账号作用域已失效（{operation}）"),
    ))
}

#[cfg(test)]
#[path = "thread_db_locked_tests.rs"]
mod tests;
