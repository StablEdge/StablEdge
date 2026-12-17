//! `/secure/office/pptx/*` 路由：Agent 侧 Office 工具的唯一落地入口。

use super::super::extractors::resolve_path_with_thread;
use super::super::SecurityState;
use super::office_agent_policy::{
    authorize_approved_docx_ops, check_agent_docx_change_set, check_agent_docx_editor_only,
    check_agent_pptx_change_set, AgentDocxSaveRequest,
};
use crate::office_worker::docx::{
    create_docx, inspect_docx, save_docx, OfficeCreateDocxRequest, OfficeDocxWriteResponse,
    OfficeInspectDocxRequest,
};
use crate::office_worker::pptx::{
    create_pptx, inspect_pptx, save_pptx, OfficeCreatePptxRequest, OfficeInspectPptxRequest,
    OfficePptxWriteResponse, OfficeSavePptxRequest,
};
use crate::office_worker::types::{
    DocxInspectResult, PptxInspectResult, XlsxCapabilities, XlsxInspectResult,
};
use crate::office_worker::xlsx::image_source::image_paths_mut;
use crate::office_worker::xlsx::{
    inspect_xlsx, save_xlsx, xlsx_capabilities, OfficeInspectXlsxRequest, OfficeSaveXlsxRequest,
    OfficeXlsxWriteResponse,
};
use crate::security::approval_ticket::now_secs;
use crate::security::approval_ticket::office_docx::docx_tickets;
use crate::security::error::SecurityError;
use axum::{extract::State, Json};

/// Agent 写 pptx。删批注等需要用户单独审批的 op（`AGENT_APPROVAL_REQUIRED_PPTX_OPS`）在读文件前
/// 整批拒绝，返回 `[OFFICE_OP_REQUIRES_APPROVAL] …`、不写盘。
pub(crate) async fn pptx_save(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeSavePptxRequest>,
) -> Result<Json<OfficePptxWriteResponse>, SecurityError> {
    check_agent_pptx_change_set(&req.change_set)
        .map_err(|e| SecurityError::Validation(e.to_string()))?;
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let written = req.path.clone();
    let res = save_pptx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        req,
    )
    .await
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    crate::recent_edits::record(&written);
    Ok(Json(res))
}

pub(crate) async fn pptx_create(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeCreatePptxRequest>,
) -> Result<Json<OfficePptxWriteResponse>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let written = req.path.clone();
    let res = create_pptx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        req,
    )
    .await
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    crate::recent_edits::record(&written);
    Ok(Json(res))
}

pub(crate) async fn pptx_inspect(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeInspectPptxRequest>,
) -> Result<Json<PptxInspectResult>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let res = inspect_pptx(state.fs_guard.clone(), state.office_worker.clone(), req)
        .await
        .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(res))
}

/// Agent 写 docx。需要用户单独审批的 op（`AGENT_APPROVAL_REQUIRED_DOCX_OPS`）：不带审批身份在读文件前
/// 整批拒绝；带身份则在路径解析后一次性核销用户批准过的票据，失败均返回
/// `[OFFICE_OP_REQUIRES_APPROVAL] …`、不写盘。编辑器专用 op（如 `docx_replace_range`）一律
/// `[OFFICE_OP_UNSUPPORTED] …`。用户经 `office_save_docx` 命令保存不走这里。
pub(crate) async fn docx_save(
    State(state): State<SecurityState>,
    Json(body): Json<AgentDocxSaveRequest>,
) -> Result<Json<OfficeDocxWriteResponse>, SecurityError> {
    let (mut req, approval) = body.into_parts();
    check_agent_docx_editor_only(&req.change_set)
        .map_err(|e| SecurityError::Validation(e.to_string()))?;
    if approval.is_none() {
        check_agent_docx_change_set(&req.change_set)
            .map_err(|e| SecurityError::Validation(e.to_string()))?;
    }
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    authorize_approved_docx_ops(
        &req.change_set,
        approval.as_ref(),
        &req.path,
        docx_tickets(),
        now_secs(),
    )
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    let written = req.path.clone();
    let res = save_docx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        req,
    )
    .await
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    crate::recent_edits::record(&written);
    Ok(Json(res))
}

pub(crate) async fn docx_create(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeCreateDocxRequest>,
) -> Result<Json<OfficeDocxWriteResponse>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let written = req.path.clone();
    let res = create_docx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        req,
    )
    .await
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    crate::recent_edits::record(&written);
    Ok(Json(res))
}

pub(crate) async fn docx_inspect(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeInspectDocxRequest>,
) -> Result<Json<DocxInspectResult>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let res = inspect_docx(state.fs_guard.clone(), state.office_worker.clone(), req)
        .await
        .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(res))
}

/// Agent 写 xlsx：先记写前基线再落盘（`save_xlsx` 内的 `write_after_baseline`）；
/// worker 定位失败的登记码经 400 响应的 message（`[CODE] …`）回到工具结果，文件不动。
/// 插图的 image_path 和工作簿路径一样先按线程解析；范围校验和读取在 save_xlsx 里。
pub(crate) async fn xlsx_save(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeSaveXlsxRequest>,
) -> Result<Json<OfficeXlsxWriteResponse>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let thread_id = req.thread_id.clone();
    for image_path in image_paths_mut(&mut req.change_set) {
        *image_path = resolve_path_with_thread(&state, image_path, thread_id.as_deref()).await?;
    }
    let written = req.path.clone();
    let res = save_xlsx(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        req,
    )
    .await
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    crate::recent_edits::record(&written);
    Ok(Json(res))
}

pub(crate) async fn xlsx_inspect(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeInspectXlsxRequest>,
) -> Result<Json<XlsxInspectResult>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let res = inspect_xlsx(state.fs_guard.clone(), state.office_worker.clone(), req)
        .await
        .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(res))
}

/// sidecar 按 worker 的 xlsx 写入能力位过滤 office 工具说明和 op 校验（附录 A.8）；不读写文件，请求体忽略。
pub(crate) async fn xlsx_caps(
    State(state): State<SecurityState>,
) -> Result<Json<XlsxCapabilities>, SecurityError> {
    let caps = xlsx_capabilities(state.office_worker.clone())
        .await
        .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(caps))
}
