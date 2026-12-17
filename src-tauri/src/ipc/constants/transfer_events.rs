//! 文件传输与下载进度的宿主事件，从 `constants.rs` 拆出；由 `events` 模块重导出，
//! 引用路径仍是 `crate::ipc::constants::events::*`。

/// 多项目联调文件传输进度。payload 包含 transfer_id、总/已传字节和文件数。
pub const FILE_TRANSFER_PROGRESS: &str = "file_transfer_progress";

/// 云盘文件下载到本机缓存的字节进度（`cloud_open_cached`）。详见 `docs/events.md`。
pub const CLOUD_OPEN_PROGRESS: &str = "cloud_open_progress";
