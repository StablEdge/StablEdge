//! `thread_*` 域命令（[`super::conversations`]）共用的辅助函数与错误码常量。

use crate::commands::error::CommandResult;
use crate::state::AppState;

use super::thread_db_locked::open_thread_conn;
use super::types::thread_err;

pub(super) const REVISION_CONFLICT: &str = "THREAD_MESSAGES_REVISION_CONFLICT";
/// 增量保存无法精确套用（对话仍是旧格式、段缺 id 或 id 重复）；前端收到后改发完整保存。
pub(super) const PATCH_UNSUPPORTED: &str = "THREAD_MESSAGES_PATCH_UNSUPPORTED";

/// 在阻塞线程池里打开 thread DB 并执行 `f`。SQLite 读写与整段消息 JSON 解析
/// 都是同步重活，直接跑在 async 命令里会占住 async runtime 的工作线程。
pub(super) async fn with_thread_db<T, F>(
    state: &AppState,
    op: &'static str,
    f: F,
) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&rusqlite::Connection) -> CommandResult<T> + Send + 'static,
{
    let user_root = state.user_root();
    let conversations_dir = state.conversations_dir();
    // 连接从池里借（Q-286），`f` 成功才放回。
    tokio::task::spawn_blocking(move || {
        open_thread_conn(&user_root, &conversations_dir)?.run(|conn| f(conn))
    })
    .await
    .map_err(|e| thread_err(op, e))?
}

/// 消息落库成功：告诉终端版这条对话的消息变了（终端跟随外部改动，`tui_bridge::thread_sync`）。
pub(super) fn messages_changed(thread_id: &str) {
    crate::tui_bridge::thread_changed(Some(thread_id), crate::tui_bridge::thread_change::MESSAGES);
}
