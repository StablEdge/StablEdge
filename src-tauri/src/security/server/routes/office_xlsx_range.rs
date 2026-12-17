//! `/secure/office/xlsx/read_range`、`/secure/office/xlsx/read_summary`（批 4）：Agent 按区间读 xlsx，
//! 以及 `office read_content` 读 xlsx 的摘要（结构 + 每表前若干格，走临时会话，不整本解析）。
//!
//! 只读：不记版本、不进 recent_edits。worker 的登记码（`OFFICE_SHEET_NOT_FOUND`、`OFFICE_OP_INVALID` 等）
//! 经 400 响应的 message 回到工具结果。

use axum::{extract::State, routing::post, Json, Router};

use super::super::extractors::resolve_path_with_thread;
use super::super::SecurityState;
use crate::office_worker::xlsx_read_range::{
    read_range, OfficeXlsxReadRangeRequest, OfficeXlsxReadRangeResponse,
};
use crate::office_worker::xlsx_read_summary::{
    read_summary, OfficeXlsxReadSummaryRequest, OfficeXlsxReadSummaryResponse,
};
use crate::security::error::SecurityError;

/// 与 Python `app/office_xlsx/range_constants.py::ROUTE_XLSX_READ_RANGE` 一致。
pub(crate) const ROUTE_XLSX_READ_RANGE: &str = "/secure/office/xlsx/read_range";
/// 与 Python `app/office_xlsx/range_constants.py::ROUTE_XLSX_READ_SUMMARY` 一致。
pub(crate) const ROUTE_XLSX_READ_SUMMARY: &str = "/secure/office/xlsx/read_summary";

/// 由 `routes::office_extra_routers` 并入总路由，鉴权中间件照旧作用于它。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route(ROUTE_XLSX_READ_RANGE, post(xlsx_read_range))
        .route(ROUTE_XLSX_READ_SUMMARY, post(xlsx_read_summary))
}

async fn xlsx_read_range(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeXlsxReadRangeRequest>,
) -> Result<Json<OfficeXlsxReadRangeResponse>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let res = read_range(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        req,
    )
    .await
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(res))
}

async fn xlsx_read_summary(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeXlsxReadSummaryRequest>,
) -> Result<Json<OfficeXlsxReadSummaryResponse>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    let res = read_summary(
        state.fs_guard.clone(),
        &state.user_root(),
        state.office_worker.clone(),
        req,
    )
    .await
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(res))
}
