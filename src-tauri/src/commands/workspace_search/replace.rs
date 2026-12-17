//! `workspace_replace_preview` / `workspace_replace_apply` 命令入口。

use crate::commands::error::CommandResult;
use crate::state::AppState;
use crate::workspace_search::replace::{run_apply, run_preview};
use crate::workspace_search::types::{
    WorkspaceReplaceApplyRequest, WorkspaceReplaceApplyResult, WorkspaceReplacePreviewRequest,
    WorkspaceReplacePreviewResult,
};
use tauri::{State, Window};

/// 预览一次工作区范围替换：定位候选文件、计算替换后内容 + diff，签发短期
/// token；不写盘。
#[tauri::command]
#[specta::specta]
pub async fn workspace_replace_preview(
    state: State<'_, AppState>,
    window: Window,
    request: WorkspaceReplacePreviewRequest,
) -> CommandResult<WorkspaceReplacePreviewResult> {
    run_preview(&state, window.label(), request).await
}

/// 应用一次已预览的替换：重新校验 token + 每文件内容/mtime 冲突检测后写入。
#[tauri::command]
#[specta::specta]
pub async fn workspace_replace_apply(
    state: State<'_, AppState>,
    request: WorkspaceReplaceApplyRequest,
) -> CommandResult<WorkspaceReplaceApplyResult> {
    run_apply(&state, request).await
}
