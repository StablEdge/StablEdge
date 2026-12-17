//! Office version commands.
//!
//! 业务与读写校验在 `office_core.rs`（终端桥共用）；这里只剩图形版的命令入口。

use tauri::State;

use crate::commands::error::CommandResult;
use crate::commands::office_core;
use crate::office_version::{OfficeVersionRecord, OfficeVersionRestoreResponse};
use crate::state::{AccountScopeToken, AppState};

/// 原测试（`office_version_tests.rs`）照旧从这里取。
#[cfg(test)]
use crate::commands::office_core::{codes, validate_readable, validate_writable};

#[tauri::command]
#[specta::specta]
pub async fn office_version_list(
    state: State<'_, AppState>,
    path: String,
    thread_id: String,
) -> CommandResult<Vec<OfficeVersionRecord>> {
    const OP: &str = "office_version_list";
    office_core::versions(&state, &path, Some(&thread_id), OP).await
}

/// 编辑器版本列表：同一文件在所有对话（含人工保存）下的版本，按时间倒序。
#[tauri::command]
#[specta::specta]
pub async fn office_version_list_all(
    state: State<'_, AppState>,
    path: String,
) -> CommandResult<Vec<OfficeVersionRecord>> {
    const OP: &str = "office_version_list_all";
    office_core::versions(&state, &path, None, OP).await
}

#[tauri::command]
#[specta::specta]
pub async fn office_version_restore(
    state: State<'_, AppState>,
    path: String,
    thread_id: String,
    version_id: String,
    scope_token: AccountScopeToken,
) -> CommandResult<OfficeVersionRestoreResponse> {
    const OP: &str = "office_version_restore";
    let _scope_guard =
        crate::commands::scope_guard::account_write_guard(&state, &scope_token, OP).await?;
    office_core::restore(&state, &path, &thread_id, &version_id, OP).await
}

#[cfg(test)]
#[path = "office_version_tests.rs"]
mod tests;
