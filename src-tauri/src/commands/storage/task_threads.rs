//! 任务图 agent 节点的隐藏对话（宿主任务引擎用；图形版走 `THREAD_CREATE { hidden: true }`）。
//!
//! 建法同渠道对话（[`ChannelThreads::ensure_thread`]），建好后标成隐藏：不进侧栏、不进对话召回，
//! 任务运行记录里按节点的 `threadRef` 打开。

use super::channel_threads::ChannelThreads;
use super::thread_db;
use super::types::thread_err;
use crate::commands::error::SerializableError;
use crate::state::AppState;

/// 确保这条隐藏对话存在（已存在时只补隐藏标记）。
pub(crate) async fn ensure_hidden_thread(
    state: &AppState,
    thread_id: &str,
    title: &str,
) -> Result<(), SerializableError> {
    ChannelThreads::from(state)
        .ensure_thread(thread_id, title, None)
        .await?;
    let _guard = state.conversations_index_lock.lock().await;
    let conn = crate::storage::db::open_user_db(&state.account_scope.user_root())
        .map_err(|e| thread_err("task_thread.open_user_db", e))?;
    thread_db::set_thread_hidden(&conn, thread_id, true)
        .map_err(|e| thread_err("task_thread.hide", e))
}
