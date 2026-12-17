//! Excel Canvas 会话命令（附录 A.1）：open / layout / readBlocks / query / close（批 1），edit（批 2）。

use tauri::State;

use crate::commands::error::CommandResult;
use crate::office_worker::xlsx_session::{
    close_session, open_session, query, read_blocks, sheet_layout,
};
use crate::office_worker::xlsx_session_edit::edit_session;
use crate::office_worker::xlsx_session_edit_types::{XlsxEditRequest, XlsxEditResult};
use crate::office_worker::xlsx_session_types::{
    XlsxCloseRequest, XlsxLayoutRequest, XlsxQueryRequest, XlsxQueryResult, XlsxReadBlocksRequest,
    XlsxReadBlocksResult, XlsxSessionOpenRequest, XlsxSessionOpenResult, XlsxSheetLayout,
};
use crate::state::AppState;

/// 打开（或原地换底稿）一个 Excel 会话；返回工作表列表、样式表和块大小。
#[tauri::command]
#[specta::specta]
pub async fn office_xlsx_open(
    state: State<'_, AppState>,
    request: XlsxSessionOpenRequest,
) -> CommandResult<XlsxSessionOpenResult> {
    open_session(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        request,
    )
    .await
}

/// 一张表的行高列宽、合并、冻结、筛选、条件格式规则和浮动对象。
#[tauri::command]
#[specta::specta]
pub async fn office_xlsx_layout(
    state: State<'_, AppState>,
    request: XlsxLayoutRequest,
) -> CommandResult<XlsxSheetLayout> {
    sheet_layout(state.office_worker.clone(), request).await
}

/// 按块取单元格（一次最多 8 块）。
#[tauri::command]
#[specta::specta]
pub async fn office_xlsx_read_blocks(
    state: State<'_, AppState>,
    request: XlsxReadBlocksRequest,
) -> CommandResult<XlsxReadBlocksResult> {
    read_blocks(state.office_worker.clone(), request).await
}

/// 按 kind 分发的只读查询（边界、统计、复制文本、取图、筛选、查找、读区域）。
#[tauri::command]
#[specta::specta]
pub async fn office_xlsx_query(
    state: State<'_, AppState>,
    request: XlsxQueryRequest,
) -> CommandResult<XlsxQueryResult> {
    query(state.office_worker.clone(), request).await
}

/// 把一批编辑 op 写进会话草稿并按依赖重算；返回新 rev、反向 op、缓存块里的补丁和失效块。
#[tauri::command]
#[specta::specta]
pub async fn office_xlsx_edit(
    state: State<'_, AppState>,
    request: XlsxEditRequest,
) -> CommandResult<XlsxEditResult> {
    edit_session(state.office_worker.clone(), request).await
}

/// 关会话；会话已不存在也算成功。
#[tauri::command]
#[specta::specta]
pub async fn office_xlsx_close(
    state: State<'_, AppState>,
    request: XlsxCloseRequest,
) -> CommandResult<()> {
    close_session(state.office_worker.clone(), request).await
}
