//! 合盖继续工作的宿主事件（macOS 专属，保护清单 §47 / §51），从 `constants.rs` 拆出；由 `events`
//! 模块重导出，引用路径仍是 `crate::ipc::constants::events::*`。

/// 合盖继续工作的状态变了。详见 `docs/events.md` §2.77。
///
/// payload: `LidAwakeStatus`（`lid_awake`）；全窗口广播，设置页 / 向导 / 托盘同步据此刷新。
pub const LID_AWAKE_STATUS_CHANGED: &str = "lid_awake_status_changed";
