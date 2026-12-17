//! 协作（@同事转发 / 收件箱）一组宿主事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。

/// 协作收件箱有变化（`collab` 同步域版本号前进，或本机写入）。详见 `docs/events.md` §2.48。
///
/// payload: `InboxChangedPayload { source_kind, thread_key }`（`sync::types`）；全窗口广播，
/// `thread_key` 为空表示整箱重读。
pub const INBOX_CHANGED: &str = "inbox_changed";
