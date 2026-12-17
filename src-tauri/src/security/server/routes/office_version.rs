//! `/secure/office/version/*` routes.

use super::super::extractors::resolve_path_with_thread;
use super::super::SecurityState;
use crate::office_version::{
    list_versions, record_current_version, restore_version, OfficeVersionRecord,
    OfficeVersionRecordInput, OfficeVersionRestoreResponse,
};
use crate::security::error::SecurityError;
use axum::{extract::State, Json};
use serde::Deserialize;

#[derive(Deserialize)]
pub(crate) struct OfficeVersionListRequest {
    path: String,
    thread_id: String,
}

#[derive(Deserialize)]
pub(crate) struct OfficeVersionRestoreRequest {
    path: String,
    thread_id: String,
    version_id: String,
}

pub(crate) async fn office_version_record(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeVersionRecordInput>,
) -> Result<Json<Option<OfficeVersionRecord>>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, Some(&req.thread_id)).await?;
    validate_path(&state, &req.path, &req.thread_id).await?;
    let record = record_current_version(&state.user_root(), req)
        .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(record))
}

pub(crate) async fn office_version_list(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeVersionListRequest>,
) -> Result<Json<Vec<OfficeVersionRecord>>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, Some(&req.thread_id)).await?;
    validate_path(&state, &req.path, &req.thread_id).await?;
    let versions = list_versions(&state.user_root(), &req.thread_id, &req.path)
        .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(versions))
}

pub(crate) async fn office_version_restore(
    State(state): State<SecurityState>,
    Json(mut req): Json<OfficeVersionRestoreRequest>,
) -> Result<Json<OfficeVersionRestoreResponse>, SecurityError> {
    req.path = resolve_path_with_thread(&state, &req.path, Some(&req.thread_id)).await?;
    validate_path(&state, &req.path, &req.thread_id).await?;
    let response = restore_version(
        &state.user_root(),
        &req.thread_id,
        &req.path,
        &req.version_id,
    )
    .map_err(|e| SecurityError::Validation(e.to_string()))?;
    Ok(Json(response))
}

async fn validate_path(
    state: &SecurityState,
    path: &str,
    thread_id: &str,
) -> Result<(), SecurityError> {
    let guard = state.fs_guard.read().await;
    guard.validate_path_for_thread(path, Some(thread_id))?;
    Ok(())
}
