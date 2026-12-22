//! 文件管理类命令聚合（P1-1b 第 7 步 → P7-5 物理拆分）。
//!
//! 历史 `commands/file_manager.rs` 单文件 800+ 行，承载三个语义正交的
//! IPC 域 + 跨域 mime/kind 工具 + 两份 manifest 读写。P7-5 把它拆成专域
//! 子模块；公共路径 `commands::file_manager::<command>` /
//! `commands::file_manager::<Type>` 保持不变。
//!
//! 子域：
//!
//! - [`types`]：错误码（`CHAT_ATTACHMENT_OP_FAILED` /
//!   `AGENT_OUTPUT_OP_FAILED`，`FS_OP_FAILED` 复用
//!   [`crate::commands::media_download::codes`]）、域级错误构造器
//!   (`chat_attachment_err` / `agent_output_err` / `fs_err`)、共享 DTO
//!   (`TempFileRow` / `AttachmentRecord` /
//!   `AgentOutputRow` / `CleanupResult` / `FileMeta` / `ThumbnailResult`)。
//! - [`manifest`]：跨域工具函数（`guess_mime` / `resolve_kind` /
//!   `is_image_ext`）；[`thumbnail`]：长边 ≤512 的小图 Data URL（`make_thumbnail_data_url`）。
//! - [`chat_attachment`]：`chat_attachment_*`（copy_local / save_paste）
//!   + `in/manifest.json` 读写；[`attachment_guard`]：`{thread_id}/in/` 的 thread_id 校验。
//! - [`chat_attachment_virtual`]：`chat_attachment_paste_virtual_files`——微信 / Outlook 等复制的虚拟
//!   文件（0010）由宿主读出内容存进 `in/`，读取与上限在 [`crate::clipboard`]。
//! - [`agent_output`]：`agent_output_*`（record / list / open / save_as /
//!   cleanup）+ `out/manifest.json` 读写 + 路径解析。
//! - [`fs_local`]：`fs_stat` / `fs_read_image_thumbnail`。
//!
//! - [`open_handlers`]：「选择其他应用…」——枚举本机能打开某类文件的程序，按宿主签发的
//!   token 打开；[`cloud_open`]：云盘文件下载到本机缓存后打开；[`cloud_drive`]：云盘文件
//!   下载到指定位置（前端另存为、Agent 写工作区），B 部分在这里加上传。
//!
//! - [`system_app`]：`fs_default_browser`——系统默认浏览器的身份与图标，供
//!   「在哪里打开」显示真实应用图标。
//!
//! 持久化形状（`{thread_id}/in/manifest.json` /
//! `{thread_id}/out/manifest.json` / 老路径 `{thread_id}_outputs.json` 兼容、
//! 字段顺序与 snake_case wire shape）与 P7-5 之前完全一致。

#[cfg(feature = "gui")]
pub(crate) mod agent_output;
/// 过期产出清理的清单与执行（不门控，图形版 `agent_output_cleanup` 与终端桥共用）。
pub(crate) mod agent_output_core;
pub(crate) mod attachment_guard;
pub(crate) mod chat_attachment;
#[cfg(feature = "gui")]
pub(crate) mod chat_attachment_virtual;
pub(crate) mod cloud_drive;
pub(crate) mod cloud_open;
#[cfg(feature = "gui")]
pub(crate) mod external_editor;
/// macOS 文件剪贴板（NSPasteboard file URL，清单 §78 / §79）。
#[cfg(all(target_os = "macos", feature = "gui"))]
mod fs_clipboard_macos;
pub(crate) mod fs_dispatch;
#[cfg(feature = "gui")]
pub(crate) mod fs_local;
#[cfg(feature = "gui")]
mod fs_local_ops;
#[cfg(feature = "gui")]
pub(crate) mod fs_transfer;
#[cfg(feature = "gui")]
mod fs_transfer_io;
pub(crate) mod manifest;
#[cfg(feature = "gui")]
pub(crate) mod open_handlers;
#[cfg(all(target_os = "macos", feature = "gui"))]
mod open_handlers_mac;
#[cfg(all(target_os = "windows", feature = "gui"))]
mod open_handlers_win;
#[cfg(all(target_os = "windows", feature = "gui"))]
mod shell_icon;
#[cfg(feature = "gui")]
pub(crate) mod system_app;
#[cfg(target_os = "macos")]
mod system_app_macos;
mod thumbnail;
mod types;

#[allow(unused_imports)]
pub use types::{
    codes, AgentOutputRow, AttachmentRecord, CleanupResult, DirEntry, FileMeta, TempFileRow,
    ThumbnailResult,
};
