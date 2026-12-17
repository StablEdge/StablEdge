//! 受保护的 DOCX「复制一份来改」命令（实现见 `office_worker::docx_copy`）。
//! 只给编辑器按钮用；Agent 没有对应入口（不是 ChangeSet op，sidecar 路由里也没有）。

use tauri::State;

use crate::commands::error::CommandResult;
use crate::commands::file_manager::fs_dispatch::{local_only_error, remote_profile_for};
use crate::office_worker::docx::OfficeDocxWriteResponse;
use crate::office_worker::docx_copy::{unprotected_docx_copy, OfficeDocxUnprotectedCopyRequest};
use crate::state::AppState;

/// 同目录生成去掉编辑保护的副本（原文件不动、不覆盖已有文件），返回副本路径。
#[tauri::command]
#[specta::specta]
pub async fn office_docx_unprotected_copy(
    state: State<'_, AppState>,
    request: OfficeDocxUnprotectedCopyRequest,
) -> CommandResult<OfficeDocxWriteResponse> {
    const OP: &str = "office_docx_unprotected_copy";
    if remote_profile_for(&state, &request.path).await.is_some() {
        return Err(local_only_error(OP));
    }
    let res =
        unprotected_docx_copy(state.fs_guard.clone(), state.office_worker.clone(), request).await?;
    crate::recent_edits::record(&res.path);
    Ok(res)
}
