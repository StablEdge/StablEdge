//! `chat_attachment_*` / `agent_output_*` / `fs_*` 域共享 DTO、错误码与
//! 错误构造器。
//!
//! - [`codes`]：本域错误 code（`CHAT_ATTACHMENT_OP_FAILED` /
//!   `AGENT_OUTPUT_OP_FAILED`）。`fs_*` 域复用
//!   [`crate::commands::media_download::codes::FS_OP_FAILED`]，遵循
//!   "字面量只定义一次"硬约束。
//! - [`TempFileRow`] / [`AttachmentRecord`]：
//!   `chat_attachment_*` wire shape。
//! - [`AgentOutputRow`] / [`CleanupResult`]：`agent_output_*` wire shape。
//! - [`FileMeta`] / [`ThumbnailResult`]：`fs_*` wire shape。
//! - [`chat_attachment_err`] / [`agent_output_err`] / [`fs_err`]：
//!   把内部 helper 的 `String` 错误转为 `SerializableError`，`message`
//!   前缀形如 `"<op>.<step>: <e>"`。

use crate::commands::error::SerializableError;
use crate::commands::media_download::codes::FS_OP_FAILED;
use serde::{Deserialize, Serialize};

pub use crate::agent_output::AgentOutputRow;

/// 本文件内部的稳定错误 code。
///
/// 与前端 `src/platform/errorCodes.ts` 的同名常量**必须一一对齐**——当前为
/// P1-5 类型真相源落地前的手工对照表。
///
/// 注意：`fs_*` 域的统一 code [`FS_OP_FAILED`] 不在本模块重复定义，而是从
/// [`crate::commands::media_download::codes`] 导入复用，与 §2.5 "字面量只定
/// 义一次"硬约束对齐。
pub mod codes {
    /// 所有 `chat_attachment_*` 命令的统一 operational 失败 code。
    pub const CHAT_ATTACHMENT_OP_FAILED: &str = "CHAT_ATTACHMENT_OP_FAILED";

    /// 所有 `agent_output_*` 命令的统一 operational 失败 code。
    pub const AGENT_OUTPUT_OP_FAILED: &str = "AGENT_OUTPUT_OP_FAILED";
}

/// 构造带 `"<op>.<step>: <e>"` 语境的 chat_attachment 域错误。
pub(super) fn chat_attachment_err<E: std::fmt::Display>(
    op: &'static str,
    step: &'static str,
    e: E,
) -> SerializableError {
    SerializableError::new(
        codes::CHAT_ATTACHMENT_OP_FAILED,
        format!("{op}.{step}: {e}"),
    )
}

/// 构造带 `"<op>.<step>: <e>"` 语境的 agent_output 域错误。
pub(super) fn agent_output_err<E: std::fmt::Display>(
    op: &'static str,
    step: &'static str,
    e: E,
) -> SerializableError {
    SerializableError::new(codes::AGENT_OUTPUT_OP_FAILED, format!("{op}.{step}: {e}"))
}

/// 构造带 `"<op>.<step>: <e>"` 语境的 fs 域错误（复用
/// `media_download::codes::FS_OP_FAILED`）。
pub(super) fn fs_err<E: std::fmt::Display>(
    op: &'static str,
    step: &'static str,
    e: E,
) -> SerializableError {
    SerializableError::new(FS_OP_FAILED, format!("{op}.{step}: {e}"))
}

/// 会话附件 manifest 行形状；wire shape（snake_case）与旧实现一致。
#[derive(Serialize, Deserialize, Clone, specta::Type)]
pub struct TempFileRow {
    pub id: String,
    pub original_name: String,
    pub original_path: String,
    pub stored_name: String,
    pub stored_path: String,
    pub file_size: i64,
    pub mime_type: String,
    pub file_kind: String,
    pub thread_id: String,
    pub created_at: i64,
    pub is_image: bool,
    #[serde(default)]
    pub thumbnail_path: String,
}

/// `chat_attachment_copy_local` / `chat_attachment_save_paste` 的返回形状；
/// wire shape 与旧 `CopyFileResult` 一致（snake_case）。
#[derive(Serialize, specta::Type)]
pub struct AttachmentRecord {
    pub id: String,
    pub stored_path: String,
    pub stored_name: String,
    pub is_image: bool,
    pub thumbnail_data_url: String,
}

/// `agent_output_cleanup`（及终端 `storage.cleanup.run` 的产出一项）的返回形状。
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CleanupResult {
    pub deleted_dirs: u64,
    pub deleted_files: u64,
    pub cutoff_date: String,
    /// 删不掉而跳过的日期目录数（被占用、无权限等）；其余照删，下次清理会再试。
    pub failed_dirs: u64,
}

/// `fs_stat` 的返回形状；wire shape（snake_case）与旧 `get_file_metadata`
/// 的 `serde_json::Value` 一致。
#[derive(Serialize, specta::Type)]
pub struct FileMeta {
    pub size: u64,
    pub is_file: bool,
    /// 最后修改时间（Unix 毫秒）；平台或远端不提供时为 `None`。
    pub modified_ms: Option<u64>,
}

/// `fs_list_dir` 返回的单个目录项；wire shape（snake_case）。
///
/// `path` 为该项的绝对路径字符串，供前端继续 `fs_list_dir`（子目录）或
/// `fs_open_path`（文件）。`is_dir` 标识是否为目录，前端据此决定是否可展开。
#[derive(Serialize, specta::Type)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// `fs_read_image_thumbnail` 的返回形状。
///
/// **语义注记**：本命令与
/// [`fs_read_as_data_url`](crate::commands::media_download::fs_read_as_data_url)
/// 的 base64 编码路径有重合，但"**仅图片** / 10 MB 上限 / 非图返空串"是业务
/// 层的附加约定。本步不合并这两个命令——合并归 P7 "语义收敛"。
#[derive(Serialize, specta::Type)]
pub struct ThumbnailResult {
    pub thumbnail_data_url: String,
}
