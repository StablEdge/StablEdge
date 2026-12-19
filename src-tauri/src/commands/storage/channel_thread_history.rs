//! 渠道 / 纯终端对话发一轮要带的上下文：history 与缓存阶段。从 `channel_threads.rs` 拆出（行数护栏），
//! 由它经 `#[path]` 挂成子模块，调用方照旧写 `threads.thread_history(...)`。

use rusqlite::Connection;

use super::super::channel_history::ThreadHistory;
use super::super::channel_segments::{TurnSegment, META_CACHE_EPOCH, SEG_SUMMARY};
use super::super::thread_db;
use super::super::types::thread_err;
use super::ChannelThreads;
use crate::commands::error::SerializableError;

impl ChannelThreads<'_> {
    /// 这条对话的 history（见 `channel_history`）与缓存阶段。从库里读而不是从内存缓存读：
    /// 再留一份内存副本只会制造"重启后明明有记录却忘了上文"这种分叉。
    pub(crate) async fn thread_history(
        &self,
        thread_id: &str,
        max_items: usize,
        max_item_chars: usize,
    ) -> Result<ThreadHistory, SerializableError> {
        let _guard = self.index_lock.lock().await;
        let conn = self.open()?;
        let raw = thread_db::load_messages(&conn, thread_id)
            .map_err(|e| thread_err("channel_thread.load_messages", e))?;
        let thread = thread_db::get_thread(&conn, thread_id)
            .map_err(|e| thread_err("channel_thread.get", e))?;
        let epoch = thread.map_or(1, |thread| thread.cache_epoch);
        Ok(ThreadHistory::from_raw(
            &raw,
            epoch,
            max_items,
            max_item_chars,
        ))
    }
}

/// 本轮落了摘要段：缓存阶段推到摘要记下的值（只增不减），历史裁剪指纹清空——同图形版收到
/// `compact` / `compact_applied` 帧时对这条对话做的事。sidecar 提交边界时宿主通常已经写过这个值，
/// 库里不小于它就不写，整轮反复重写也只多一次读。锁由调用方持有。
pub(super) fn advance_cache_epoch(
    conn: &Connection,
    thread_id: &str,
    segments: &[TurnSegment],
) -> Result<(), SerializableError> {
    let Some(epoch) = segments
        .iter()
        .filter(|segment| segment.seg_type == SEG_SUMMARY)
        .filter_map(|segment| segment.metadata.as_ref()?.get(META_CACHE_EPOCH)?.as_u64())
        .max()
    else {
        return Ok(());
    };
    let current = thread_db::get_thread(conn, thread_id)
        .map_err(|e| thread_err("channel_thread.get", e))?
        .map(|thread| thread.cache_epoch);
    if current.is_none_or(|current| current >= epoch) {
        return Ok(());
    }
    thread_db::update_thread_retrying(
        conn,
        thread_id,
        thread_db::ThreadUpdatePatch {
            cache_epoch: Some(epoch),
            history_trim_fingerprint: Some(String::new()),
            ..thread_db::ThreadUpdatePatch::default()
        },
    )
    .map_err(|e| thread_err("channel_thread.cache_epoch", e))
}
