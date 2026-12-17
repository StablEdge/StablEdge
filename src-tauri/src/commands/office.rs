use tauri::State;

use crate::commands::error::CommandResult;
pub use crate::commands::office_external::OfficeExternalApp;
use crate::office_worker::docx::{
    inspect_docx, save_docx, OfficeDocxWriteResponse, OfficeInspectDocxRequest,
    OfficeSaveDocxRequest,
};
use crate::office_worker::pptx::{
    create_pptx, save_pptx, OfficeCreatePptxRequest, OfficePptxWriteResponse, OfficeSavePptxRequest,
};
use crate::office_worker::types::{DocxInspectResult, XlsxInspectResult};
use crate::office_worker::xlsx::{
    inspect_xlsx, save_xlsx, OfficeInspectXlsxRequest, OfficeSaveXlsxRequest,
    OfficeXlsxWriteResponse,
};
use crate::state::AppState;
use std::path::Path;

pub(crate) use crate::office_worker::xlsx::OFFICE_MANUAL_THREAD_ID;
const OFFICE_MANUAL_SAVE_ACTION: &str = "manual_save";
const OFFICE_PPTX_TOOL_NAME: &str = "office_pptx";
const OFFICE_DOCX_TOOL_NAME: &str = "office_docx";

#[tauri::command]
#[specta::specta]
pub async fn office_create_pptx(
    state: State<'_, AppState>,
    request: OfficeCreatePptxRequest,
) -> CommandResult<OfficePptxWriteResponse> {
    create_pptx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        request,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn office_docx_inspect(
    state: State<'_, AppState>,
    request: OfficeInspectDocxRequest,
) -> CommandResult<DocxInspectResult> {
    inspect_docx(state.fs_guard.clone(), state.office_worker.clone(), request).await
}

#[tauri::command]
#[specta::specta]
pub async fn office_save_xlsx(
    state: State<'_, AppState>,
    request: OfficeSaveXlsxRequest,
) -> CommandResult<OfficeXlsxWriteResponse> {
    let written = request.path.clone();
    let res = save_xlsx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        request,
    )
    .await?;
    crate::recent_edits::record(&written);
    Ok(res)
}

/// 人工保存 PPTX：编辑器把本地改动生成 ChangeSet，经 office-worker 写回原文件并记一份版本。
///
/// 人工保存不是 Agent 改动：忽略请求里的 `thread_id`，不进 edit_cache（不出现在待审改动里），
/// 只在 `office-manual` 作用域记一份版本。
#[tauri::command]
#[specta::specta]
pub async fn office_save_pptx(
    state: State<'_, AppState>,
    mut request: OfficeSavePptxRequest,
) -> CommandResult<OfficePptxWriteResponse> {
    request.thread_id = None;
    let before_hash = hash_before_save(&request.path);
    let res = save_pptx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        request,
    )
    .await?;
    after_manual_save(&state, &res.path, OFFICE_PPTX_TOOL_NAME, before_hash);
    Ok(res)
}

/// 人工保存 DOCX：同 `office_save_pptx`。
#[tauri::command]
#[specta::specta]
pub async fn office_save_docx(
    state: State<'_, AppState>,
    mut request: OfficeSaveDocxRequest,
) -> CommandResult<OfficeDocxWriteResponse> {
    request.thread_id = None;
    let before_hash = hash_before_save(&request.path);
    let res = save_docx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        request,
    )
    .await?;
    after_manual_save(&state, &res.path, OFFICE_DOCX_TOOL_NAME, before_hash);
    Ok(res)
}

fn hash_before_save(path: &str) -> Option<String> {
    crate::office_version::content_hash(Path::new(path)).ok()
}

/// 人工保存成功后：登记最近写盘，并在 `office-manual` 作用域记版本。记版本失败只告警，不推翻已写入的保存。
fn after_manual_save(
    state: &AppState,
    written: &str,
    tool_name: &str,
    before_hash: Option<String>,
) {
    crate::recent_edits::record(written);
    let input = manual_version_input(written, tool_name, before_hash);
    if let Err(e) = crate::office_version::record_current_version(&state.user_root(), input) {
        tracing::warn!(target: "office_version", "manual save version record failed: {e}");
    }
}

fn manual_version_input(
    path: &str,
    tool_name: &str,
    before_hash: Option<String>,
) -> crate::office_version::OfficeVersionRecordInput {
    crate::office_version::OfficeVersionRecordInput {
        path: path.to_string(),
        thread_id: OFFICE_MANUAL_THREAD_ID.to_string(),
        turn_id: None,
        tool_call_id: None,
        tool_name: tool_name.to_string(),
        action_name: OFFICE_MANUAL_SAVE_ACTION.to_string(),
        before_hash,
    }
}

#[tauri::command]
#[specta::specta]
pub async fn office_xlsx_inspect(
    state: State<'_, AppState>,
    request: OfficeInspectXlsxRequest,
) -> CommandResult<XlsxInspectResult> {
    inspect_xlsx(state.fs_guard.clone(), state.office_worker.clone(), request).await
}

#[tauri::command]
#[specta::specta]
pub async fn office_preferred_external_app() -> CommandResult<OfficeExternalApp> {
    Ok(crate::commands::office_external::preferred_external_app())
}

/// 业务在 `office_external.rs`（终端桥共用）；图形版不关心用了哪个程序。
#[tauri::command]
#[specta::specta]
pub async fn office_open_external(state: State<'_, AppState>, path: String) -> CommandResult<()> {
    const OP: &str = "office_open_external";
    crate::commands::office_external::open_external(&state, &path, OP)
        .await
        .map(drop)
}

#[cfg(test)]
#[path = "office_tests.rs"]
mod tests;
