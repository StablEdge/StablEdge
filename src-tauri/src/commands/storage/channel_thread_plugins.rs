//! 渠道（IM）对话接入的插件：`meta_json.plugins` 的只读解析。
//!
//! [`super::channel_threads::ChannelThreads`] 在 `index_lock` 下读写这一项；对话安全档的插件检查
//! （docs/mode/手机安全档契约.md §7.8.1）只读、不持锁，直接用这里的 [`read_thread_plugins`]。

use super::channel_threads::META_PLUGINS;
use super::thread_db;

/// IM 对话 id 的前缀（`channel/thread_identity.rs::thread_prefix`），与桌面 `thread-…` 不相交。
const CHANNEL_THREAD_PREFIX: &str = "channel-";

/// 是不是渠道（IM）对话。
pub(crate) fn is_channel_thread(thread_id: &str) -> bool {
    thread_id.starts_with(CHANNEL_THREAD_PREFIX)
}

/// 读 `meta_json.plugins`；没有就是空表。
pub(crate) fn read_thread_plugins(
    conn: &rusqlite::Connection,
    thread_id: &str,
) -> rusqlite::Result<Vec<String>> {
    let meta = thread_db::thread_meta(conn, thread_id)?;
    Ok(meta
        .get(META_PLUGINS)
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(serde_json::Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channel_ids_are_told_apart_from_desktop_ids() {
        assert!(is_channel_thread("channel-lark-abcdef"));
        assert!(!is_channel_thread("thread-1793404800000"));
    }
}
