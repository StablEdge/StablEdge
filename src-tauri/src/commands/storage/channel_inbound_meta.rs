//! 带 `metadata` 的入站用户段（宿主投递轮：peer 消息、定时、问题回答等系统来源）。
//!
//! 和 [`super::channel_threads::ChannelThreads::append_inbound`] 同一条写法（持索引锁、按段追加），
//! 只多带段 `metadata`，并返回写入的段 id（问题回传结算要带 `segment_id`）。
//! 单拆一个文件：`channel_threads.rs` 已在行数基线上，不再变长。

use serde_json::Value;

use super::channel_turn_write;
use super::types::thread_err;
use crate::commands::error::SerializableError;
use crate::state::AppState;

/// 追加一条用户段，`metadata` 原样进段的 `metadata` 字段；返回段 id。
pub(crate) async fn append_inbound_with_metadata(
    state: &AppState,
    thread_id: &str,
    content: &str,
    metadata: &Value,
) -> Result<String, SerializableError> {
    let _guard = state.conversations_index_lock.lock().await;
    let conn = crate::storage::db::open_user_db(&state.user_root())
        .map_err(|e| thread_err("channel_thread.open_user_db", e))?;
    channel_turn_write::append_with(&conn, thread_id, "user", "user", content, Some(metadata))
}
