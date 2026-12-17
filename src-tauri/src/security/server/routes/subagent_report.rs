//! `/secure/subagent-report/*` — 研究子代理写自己的调研报告、续跑失败时删掉残留
//! （见 [`crate::security::subagent_report`]），以及主 Agent 把本对话的报告存入项目
//! （见 [`crate::security::subagent_report_save`]）。
//!
//! 路径由宿主按 `thread_id` + `worker_id` 计算，调用方传不进路径；文件网关对报告目录只读，
//! 这里是唯一的写入 / 删除口。三条路由由 [`router`] 提供，`build_router` 一行 merge 挂上。

use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::path_norm::external_string;
use crate::security::subagent_report::{
    self, ReportDeleteRequest, ReportDeleteResult, ReportWriteRequest, ReportWriteResult,
};
use crate::security::subagent_report_save::{
    save_to_project, SaveError, ERROR_NAME_EXHAUSTED, ERROR_NOT_REPORT, ERROR_NO_PROJECT,
};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::Router;
use axum::{extract::State, Json};
use serde::{Deserialize, Serialize};

/// 本模块的路由片段（写、删、存入项目）。
pub(crate) fn router() -> Router<SecurityState> {
    Router::new()
        .route("/secure/subagent-report/write", post(subagent_report_write))
        .route(
            "/secure/subagent-report/delete",
            post(subagent_report_delete),
        )
        .route("/secure/subagent-report/save", post(subagent_report_save))
}

/// `POST /secure/subagent-report/write` — 追加或覆盖一份报告。
///
/// - **调用方**：sidecar（`write_report` 工具）
/// - **请求体**：`{ thread_id, worker_id, content, mode: "append" | "replace" }`
/// - **响应**：`{ path, bytes }`
pub(crate) async fn subagent_report_write(
    State(state): State<SecurityState>,
    Json(req): Json<ReportWriteRequest>,
) -> Result<Json<ReportWriteResult>, SecurityError> {
    require_main_thread(&req.thread_id)?;
    let conversations_dir = state.conversations_dir();
    tokio::task::spawn_blocking(move || subagent_report::write_report(&conversations_dir, &req))
        .await
        .map_err(|error| SecurityError::SandboxExecution(error.to_string()))?
        .map(Json)
}

/// `POST /secure/subagent-report/delete` — 删掉一份报告（不存在时 `deleted=false`）。
///
/// - **调用方**：sidecar（续跑失败回滚 `restore_report`）
/// - **请求体**：`{ thread_id, worker_id }`
/// - **响应**：`{ deleted }`
pub(crate) async fn subagent_report_delete(
    State(state): State<SecurityState>,
    Json(req): Json<ReportDeleteRequest>,
) -> Result<Json<ReportDeleteResult>, SecurityError> {
    require_main_thread(&req.thread_id)?;
    let conversations_dir = state.conversations_dir();
    tokio::task::spawn_blocking(move || subagent_report::delete_report(&conversations_dir, &req))
        .await
        .map_err(|error| SecurityError::SandboxExecution(error.to_string()))?
        .map(Json)
}

#[derive(Debug, Deserialize)]
pub(crate) struct ReportSaveRequest {
    /// 当前主对话；sidecar 按本轮填写，只能存自己对话的报告。
    pub thread_id: String,
    pub worker_id: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct ReportSaveResponse {
    /// 写入后的绝对路径（外部格式）。
    pub path: String,
    /// 相对项目根的路径（`docs/subagent-reports/<标题>.md`）。
    pub relative_path: String,
}

/// `POST /secure/subagent-report/save` — 把本对话的一份报告存入项目（与报告卡片「存入项目」同一套逻辑）。
///
/// - **调用方**：sidecar（`subagent_tool action=save_report`，只有主 Agent 有这个工具）
/// - **请求体**：`{ thread_id, worker_id }`；文件名取报告的一级标题
/// - **响应**：`{ path, relative_path }`；失败为 `{ code, message }`
pub(crate) async fn subagent_report_save(
    State(state): State<SecurityState>,
    Json(req): Json<ReportSaveRequest>,
) -> Result<Json<ReportSaveResponse>, Response> {
    if let Err(error) = require_main_thread(&req.thread_id) {
        return Err(save_error_response(
            StatusCode::BAD_REQUEST,
            subagent_report::ERROR_INVALID_ID,
            error.to_string(),
        ));
    }
    let saved = save_to_project(
        &state.fs_guard,
        &state.conversations_dir(),
        &state.user_root(),
        &req.thread_id,
        &req.worker_id,
        None,
    )
    .await
    .map_err(|error| {
        let status = save_status(&error);
        save_error_response(status, error.code, error.message)
    })?;
    Ok(Json(ReportSaveResponse {
        path: external_string(&saved.path),
        relative_path: saved.relative_path,
    }))
}

fn save_status(error: &SaveError) -> StatusCode {
    match error.code {
        ERROR_NOT_REPORT => StatusCode::NOT_FOUND,
        ERROR_NAME_EXHAUSTED => StatusCode::CONFLICT,
        subagent_report::ERROR_INVALID_ID => StatusCode::BAD_REQUEST,
        ERROR_NO_PROJECT => StatusCode::UNPROCESSABLE_ENTITY,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

/// 存入失败的错误体 `{ code, message }`（与 recall 路由同形，sidecar 按 `code` 分流）。
fn save_error_response(status: StatusCode, code: &str, message: String) -> Response {
    (
        status,
        Json(serde_json::json!({ "code": code, "message": message })),
    )
        .into_response()
}

fn require_main_thread(thread_id: &str) -> Result<(), SecurityError> {
    if crate::git_worktree::subagent_overlay(thread_id).is_some() {
        return Err(SecurityError::Validation(format!(
            "{}: thread_id 必须是主对话 ID",
            subagent_report::ERROR_INVALID_ID
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_errors_map_to_distinct_statuses_with_code_body() {
        let not_found = SaveError {
            code: ERROR_NOT_REPORT,
            message: "x".into(),
        };
        assert_eq!(save_status(&not_found), StatusCode::NOT_FOUND);
        let exhausted = SaveError {
            code: ERROR_NAME_EXHAUSTED,
            message: "x".into(),
        };
        assert_eq!(save_status(&exhausted), StatusCode::CONFLICT);
        let failed = SaveError {
            code: crate::security::subagent_report_save::ERROR_SAVE_FAILED,
            message: "x".into(),
        };
        assert_eq!(save_status(&failed), StatusCode::INTERNAL_SERVER_ERROR);
        let response = save_error_response(StatusCode::NOT_FOUND, ERROR_NOT_REPORT, "m".into());
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
