use std::path::Path;
use std::sync::Arc;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::RwLock;

use crate::commands::error::SerializableError;
use crate::office_version::{content_hash, record_current_version, OfficeVersionRecordInput};
use crate::security::FileSecurityGuard;

use super::types::{
    codes, DocxApplyChangeSetParams, DocxInspectParams, DocxInspectResult, OfficeChangeSet,
};
use super::write_guard::write_after_baseline;
use super::OfficeWorkerManager;

const OFFICE_DOCX_TOOL_NAME: &str = "office_docx";
const OFFICE_DOCX_APPLY_ACTION: &str = "apply_changes";
const OFFICE_DOCX_CREATE_ACTION: &str = "create_blank";

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeSaveDocxRequest {
    pub path: String,
    pub data_url: Option<String>,
    pub change_set: OfficeChangeSet,
    pub thread_id: Option<String>,
    pub action_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeCreateDocxRequest {
    pub path: String,
    pub title: Option<String>,
    pub thread_id: Option<String>,
    pub action_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeInspectDocxRequest {
    pub path: String,
    pub data_url: Option<String>,
    pub thread_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeDocxWriteResponse {
    pub success: bool,
    pub path: String,
    pub byte_size: u64,
}

pub async fn save_docx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeSaveDocxRequest,
) -> Result<OfficeDocxWriteResponse, SerializableError> {
    let input_base64 = match req.data_url.as_deref() {
        Some(data_url) => data_url_payload(data_url)?,
        None => read_docx_base64(fs_guard.clone(), &req.path).await?,
    };
    let result = worker
        .apply_docx_change_set(&DocxApplyChangeSetParams {
            docx_base64: input_base64,
            change_set: req.change_set,
        })
        .await?;
    write_base64_docx(
        fs_guard,
        user_root,
        &req.path,
        req.thread_id.as_deref(),
        req.action_name
            .as_deref()
            .unwrap_or(OFFICE_DOCX_APPLY_ACTION),
        &result.docx_base64,
    )
    .await
}

pub async fn create_docx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeCreateDocxRequest,
) -> Result<OfficeDocxWriteResponse, SerializableError> {
    let resolved = {
        let guard = fs_guard.read().await;
        guard
            .validate_path(&req.path)
            .map_err(security_to_command)?
    };
    if resolved.exists() {
        return Err(SerializableError::new(
            codes::OFFICE_INVALID_PAYLOAD,
            format!("target already exists: {}", resolved.display()),
        ));
    }
    let result = worker
        .create_blank_docx(&super::types::DocxCreateBlankParams { title: req.title })
        .await?;
    let response = write_new_base64_docx(&resolved, &result.docx_base64).await?;
    if let Some(thread_id) = req.thread_id.as_deref() {
        record_docx_version(
            user_root,
            &response.path,
            thread_id,
            req.action_name
                .as_deref()
                .unwrap_or(OFFICE_DOCX_CREATE_ACTION),
            None,
        );
    }
    Ok(response)
}

pub async fn inspect_docx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeInspectDocxRequest,
) -> Result<DocxInspectResult, SerializableError> {
    let input_base64 = match req.data_url.as_deref() {
        Some(data_url) => data_url_payload(data_url)?,
        None => read_docx_base64(fs_guard, &req.path).await?,
    };
    worker
        .inspect_docx(&DocxInspectParams {
            docx_base64: input_base64,
        })
        .await
}

async fn read_docx_base64(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    path: &str,
) -> Result<String, SerializableError> {
    let resolved = {
        let guard = fs_guard.read().await;
        guard.validate_path(path).map_err(security_to_command)?
    };
    let bytes = tokio::fs::read(&resolved)
        .await
        .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?;
    Ok(STANDARD.encode(bytes))
}

async fn write_base64_docx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    path: &str,
    thread_id: Option<&str>,
    action_name: &str,
    base64: &str,
) -> Result<OfficeDocxWriteResponse, SerializableError> {
    let resolved = {
        let guard = fs_guard.read().await;
        guard.validate_path(path).map_err(security_to_command)?
    };
    let before_hash = content_hash(&resolved).ok();
    let target: &Path = &resolved;
    let response = write_after_baseline(
        user_root,
        thread_id,
        target,
        OFFICE_DOCX_TOOL_NAME,
        move || write_new_base64_docx(target, base64),
    )
    .await?;
    if let Some(thread) = thread_id {
        record_docx_version(user_root, &response.path, thread, action_name, before_hash);
    }
    Ok(response)
}

async fn write_new_base64_docx(
    resolved: &Path,
    base64: &str,
) -> Result<OfficeDocxWriteResponse, SerializableError> {
    let bytes = STANDARD
        .decode(base64)
        .map_err(|e| SerializableError::new(codes::OFFICE_INVALID_PAYLOAD, e.to_string()))?;
    if let Some(parent) = resolved.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?;
    }
    tokio::fs::write(resolved, &bytes)
        .await
        .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?;
    Ok(OfficeDocxWriteResponse {
        success: true,
        path: resolved.to_string_lossy().to_string(),
        byte_size: bytes.len() as u64,
    })
}

fn data_url_payload(data_url: &str) -> Result<String, SerializableError> {
    data_url
        .split_once(";base64,")
        .map(|(_, b64)| b64.to_string())
        .ok_or_else(|| SerializableError::new(codes::OFFICE_INVALID_PAYLOAD, "invalid data url"))
}

fn security_to_command(err: crate::security::error::SecurityError) -> SerializableError {
    SerializableError::new(codes::OFFICE_IO_FAILED, err.to_string())
}

fn record_docx_version(
    user_root: &Path,
    path: &str,
    thread_id: &str,
    action_name: &str,
    before_hash: Option<String>,
) {
    if let Err(e) = record_current_version(
        user_root,
        OfficeVersionRecordInput {
            path: path.to_string(),
            thread_id: thread_id.to_string(),
            turn_id: None,
            tool_call_id: None,
            tool_name: OFFICE_DOCX_TOOL_NAME.to_string(),
            action_name: action_name.to_string(),
            before_hash,
        },
    ) {
        tracing::warn!(target: "office_version", "office_docx version record failed: {e}");
    }
}
