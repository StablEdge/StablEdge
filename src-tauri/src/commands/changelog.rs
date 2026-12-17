//! `changelog` 域：读取打包随附的逐版本更新公告（`version_content/<version>.md`）。
//!
//! 薄入口：读取主体在 [`crate::commands::changelog_core`]（终端 `changelog.*` 共用），这里只取
//! `HostContext`。语义不变：缺目录 / 缺文件只意味着"无公告"，返回空列表。

use crate::commands::changelog_core::{self, codes};
use crate::commands::error::{CommandResult, SerializableError};

pub use crate::commands::changelog_core::ChangelogEntry;

/// 返回打包随附的全部版本更新公告（无序，前端自行按 semver 排序）。
///
/// 目录缺失（旧包未携带 / 资源未解析）视为正常态，返回空列表；仅当
/// `resource_dir` 解析失败或目录存在却枚举失败时返回 `CHANGELOG_READ_FAILED`。
/// 单个 `.md` 文件读失败被跳过（best-effort），不让一条坏数据拖垮整个公告面板。
#[tauri::command]
#[specta::specta]
pub async fn app_changelog() -> CommandResult<Vec<ChangelogEntry>> {
    let ctx = crate::host::context()
        .map_err(|e| SerializableError::internal(codes::CHANGELOG_READ_FAILED, e))?;
    changelog_core::list(ctx)
}
