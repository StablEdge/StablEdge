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
    codes, OfficeChangeSet, PptxApplyChangeSetParams, PptxCreateBlankParams, PptxInspectParams,
    PptxInspectResult,
};
use super::write_guard::write_after_baseline;
use super::OfficeWorkerManager;

const DATA_URL_MARKER: &str = ";base64,";
const OFFICE_PPTX_TOOL_NAME: &str = "office_pptx";
const OFFICE_PPTX_APPLY_ACTION: &str = "apply_changes";
const OFFICE_PPTX_CREATE_ACTION: &str = "create_blank";

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeSavePptxRequest {
    pub path: String,
    pub data_url: Option<String>,
    pub change_set: OfficeChangeSet,
    pub thread_id: Option<String>,
    pub action_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeCreatePptxRequest {
    pub path: String,
    pub title: Option<String>,
    pub thread_id: Option<String>,
    pub action_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeInspectPptxRequest {
    pub path: String,
    pub thread_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficePptxWriteResponse {
    pub success: bool,
    pub path: String,
    pub byte_size: u64,
}

pub async fn save_pptx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeSavePptxRequest,
) -> Result<OfficePptxWriteResponse, SerializableError> {
    let input_base64 = match req.data_url.as_deref() {
        Some(data_url) => data_url_payload(data_url)?,
        None => read_pptx_base64(fs_guard.clone(), &req.path).await?,
    };
    let result = worker
        .apply_change_set(&PptxApplyChangeSetParams {
            pptx_base64: input_base64,
            change_set: req.change_set,
        })
        .await?;
    write_base64_pptx(
        fs_guard,
        user_root,
        &req.path,
        req.thread_id.as_deref(),
        req.action_name
            .as_deref()
            .unwrap_or(OFFICE_PPTX_APPLY_ACTION),
        &result.pptx_base64,
    )
    .await
}

async fn read_pptx_base64(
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

pub async fn create_pptx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeCreatePptxRequest,
) -> Result<OfficePptxWriteResponse, SerializableError> {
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
        .create_blank(&PptxCreateBlankParams { title: req.title })
        .await?;
    let response = write_new_base64_pptx(&resolved, &result.pptx_base64).await?;
    if let Some(thread_id) = req.thread_id.as_deref() {
        record_office_version(
            user_root,
            &response.path,
            thread_id,
            req.action_name
                .as_deref()
                .unwrap_or(OFFICE_PPTX_CREATE_ACTION),
            None,
        );
    }
    Ok(response)
}

pub async fn inspect_pptx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeInspectPptxRequest,
) -> Result<PptxInspectResult, SerializableError> {
    let resolved = {
        let guard = fs_guard.read().await;
        guard
            .validate_path(&req.path)
            .map_err(security_to_command)?
    };
    let bytes = tokio::fs::read(&resolved)
        .await
        .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?;
    worker
        .inspect(&PptxInspectParams {
            pptx_base64: STANDARD.encode(bytes),
        })
        .await
}

fn data_url_payload(data_url: &str) -> Result<String, SerializableError> {
    data_url
        .split_once(DATA_URL_MARKER)
        .map(|(_, payload)| payload.to_string())
        .ok_or_else(|| {
            SerializableError::new(
                codes::OFFICE_INVALID_PAYLOAD,
                "PPTX payload must be a base64 data URL",
            )
        })
}

async fn write_base64_pptx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    path: &str,
    thread_id: Option<&str>,
    action_name: &str,
    base64: &str,
) -> Result<OfficePptxWriteResponse, SerializableError> {
    let resolved = {
        let guard = fs_guard.read().await;
        guard.validate_path(path).map_err(security_to_command)?
    };
    let before_hash = content_hash(&resolved).ok();
    // 写前基线在 edit_cache 快照之前：基线失败就整次不写，也不留下无对应写入的待审基线。
    let target: &Path = &resolved;
    let response = write_after_baseline(
        user_root,
        thread_id,
        target,
        OFFICE_PPTX_TOOL_NAME,
        move || async move {
            if let Some(thread) = thread_id {
                if let Err(e) =
                    crate::edit_cache::snapshot_before_write_async(user_root, thread, target).await
                {
                    tracing::warn!(target: "edit_cache", "office snapshot failed: {e}");
                }
            }
            write_new_base64_pptx(target, base64).await
        },
    )
    .await?;
    if let Some(thread) = thread_id {
        record_office_version(user_root, &response.path, thread, action_name, before_hash);
    }
    Ok(response)
}

async fn write_new_base64_pptx(
    resolved: &Path,
    base64: &str,
) -> Result<OfficePptxWriteResponse, SerializableError> {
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
    Ok(OfficePptxWriteResponse {
        success: true,
        path: resolved.to_string_lossy().to_string(),
        byte_size: bytes.len() as u64,
    })
}

fn security_to_command(err: crate::security::error::SecurityError) -> SerializableError {
    SerializableError::new(codes::OFFICE_IO_FAILED, err.to_string())
}

fn record_office_version(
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
            tool_name: OFFICE_PPTX_TOOL_NAME.to_string(),
            action_name: action_name.to_string(),
            before_hash,
        },
    ) {
        tracing::warn!(target: "office_version", "office_pptx version record failed: {e}");
    }
}
