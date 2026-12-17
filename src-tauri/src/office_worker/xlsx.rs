use std::future::Future;
use std::path::{Path, PathBuf};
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
    codes, method, OfficeChangeSet, XlsxApplyChangeSetParams, XlsxCapabilities, XlsxInspectParams,
    XlsxInspectResult,
};
use super::write_guard::write_after_baseline;
use super::OfficeWorkerManager;
use save_output::{check_base_hash, SaveOutput};

#[path = "xlsx_save_output.rs"]
mod save_output;

/// Agent 插图的 image_path → media_base64（批 4）；HTTP 路由用 image_paths_mut 先解析相对路径。
#[path = "xlsx_image_source.rs"]
pub(crate) mod image_source;

const DATA_URL_MARKER: &str = ";base64,";
/// 人工保存的版本作用域；与前端 `OFFICE_MANUAL_THREAD_ID` 一致。编辑器人工保存 xlsx 仍带这个
/// 作用域：只记版本，不进 edit_cache（不是 Agent 待审改动）。`commands::office` 从这里取（那边
/// 只在 GUI 宿主编译）。
pub(crate) const OFFICE_MANUAL_THREAD_ID: &str = "office-manual";
const OFFICE_XLSX_TOOL_NAME: &str = "office_xlsx";
const OFFICE_XLSX_APPLY_ACTION: &str = "apply_changes";

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeSaveXlsxRequest {
    pub path: String,
    pub data_url: Option<String>,
    pub change_set: OfficeChangeSet,
    pub thread_id: Option<String>,
    pub action_name: Option<String>,
    /// 底稿指纹：编辑器打开时文件内容的 SHA-256（小写 hex，同会话 fileHash）。和磁盘当前内容
    /// 不一致返回 `OFFICE_XLSX_BASE_CHANGED`、不写盘；Agent 保存不传。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeInspectXlsxRequest {
    pub path: String,
    pub data_url: Option<String>,
    pub thread_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeXlsxWriteResponse {
    pub success: bool,
    pub path: String,
    pub byte_size: u64,
}

/// 带 `data_url`（前端手里的整份工作簿）走旧的 base64 路径；否则按路径保存：worker 只读原文件、
/// 写到临时输出，这里读回后照旧「写前基线 → edit_cache 快照 → 写盘 → 记版本」。
/// `base_hash` 在调 worker 前先核一次（早失败），写盘前再核一次（挡住保存期间的改动）。
pub async fn save_xlsx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeSaveXlsxRequest,
) -> Result<OfficeXlsxWriteResponse, SerializableError> {
    let resolved = resolve_xlsx_path(fs_guard.clone(), &req.path).await?;
    let thread_id = req.thread_id.as_deref();
    // 插图的本机路径先在宿主校验并读成字节；worker 不读路径。
    let change_set = image_source::inline_image_paths(&fs_guard, thread_id, req.change_set).await?;
    let action_name = req
        .action_name
        .as_deref()
        .unwrap_or(OFFICE_XLSX_APPLY_ACTION);
    let base_hash = req.base_hash.as_deref();
    if let Some(data_url) = req.data_url.as_deref() {
        let params = XlsxApplyChangeSetParams {
            xlsx_base64: Some(data_url_payload(data_url)?),
            xlsx_path: None,
            output_path: None,
            change_set,
        };
        let applied = async { decode_base64_result(worker.apply_xlsx_change_set(&params).await?) };
        return commit_applied_xlsx(
            user_root,
            &resolved,
            thread_id,
            action_name,
            base_hash,
            applied,
        )
        .await;
    }
    if base_hash.is_some() {
        check_base_hash(base_hash, content_hash(&resolved).ok().as_deref())?;
    }
    let output = SaveOutput::create(user_root).await?;
    let params = XlsxApplyChangeSetParams {
        xlsx_base64: None,
        xlsx_path: Some(resolved.to_string_lossy().to_string()),
        output_path: Some(output.path_string()),
        change_set,
    };
    let applied = async {
        worker.apply_xlsx_change_set(&params).await?;
        output.read().await
    };
    commit_applied_xlsx(
        user_root,
        &resolved,
        thread_id,
        action_name,
        base_hash,
        applied,
    )
    .await
}

fn decode_base64_result(
    result: super::types::XlsxApplyChangeSetResult,
) -> Result<Vec<u8>, SerializableError> {
    let base64 = result.xlsx_base64.ok_or_else(|| {
        SerializableError::new(codes::OFFICE_INVALID_PAYLOAD, "worker returned no workbook")
    })?;
    STANDARD
        .decode(base64)
        .map_err(|e| SerializableError::new(codes::OFFICE_INVALID_PAYLOAD, e.to_string()))
}

pub async fn inspect_xlsx(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeInspectXlsxRequest,
) -> Result<XlsxInspectResult, SerializableError> {
    let input_base64 = match req.data_url.as_deref() {
        Some(data_url) => data_url_payload(data_url)?,
        None => read_xlsx_base64(fs_guard, &req.path).await?,
    };
    worker
        .inspect_xlsx(&XlsxInspectParams {
            xlsx_base64: input_base64,
        })
        .await
}

/// 问 worker 的 xlsx 写入能力位（不读写文件）。
pub async fn xlsx_capabilities(
    worker: Arc<OfficeWorkerManager>,
) -> Result<XlsxCapabilities, SerializableError> {
    worker
        .request(method::XLSX_CAPABILITIES, &serde_json::json!({}))
        .await
}

async fn read_xlsx_base64(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    path: &str,
) -> Result<String, SerializableError> {
    let resolved = resolve_xlsx_path(fs_guard, path).await?;
    let bytes = tokio::fs::read(&resolved)
        .await
        .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?;
    Ok(STANDARD.encode(bytes))
}

async fn resolve_xlsx_path(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    path: &str,
) -> Result<PathBuf, SerializableError> {
    let guard = fs_guard.read().await;
    guard.validate_path(path).map_err(security_to_command)
}

/// 把 worker 产出的工作簿落盘，顺序与 pptx 一致：写前基线 → edit_cache 快照 → 写入 → 写后版本。
/// 人工保存作用域（`office-manual`）不拍 edit_cache 快照。
///
/// `applied` 是 worker 的 applyChangeSet（产出新工作簿字节）：整批失败（如 `OFFICE_SHEET_NOT_FOUND`）
/// 时这里直接返回，不记基线、不拍快照、不写盘；payload 解不开、底稿指纹对不上也在基线之前报错，
/// 不留下无对应写入的待审基线。
async fn commit_applied_xlsx<Fut>(
    user_root: &Path,
    target: &Path,
    thread_id: Option<&str>,
    action_name: &str,
    base_hash: Option<&str>,
    applied: Fut,
) -> Result<OfficeXlsxWriteResponse, SerializableError>
where
    Fut: Future<Output = Result<Vec<u8>, SerializableError>>,
{
    let bytes = applied.await?;
    let before_hash = content_hash(target).ok();
    check_base_hash(base_hash, before_hash.as_deref())?;
    let response = write_after_baseline(
        user_root,
        thread_id,
        target,
        OFFICE_XLSX_TOOL_NAME,
        move || async move {
            if let Some(thread) = thread_id.filter(|t| *t != OFFICE_MANUAL_THREAD_ID) {
                if let Err(e) =
                    crate::edit_cache::snapshot_before_write_async(user_root, thread, target).await
                {
                    tracing::warn!(target: "edit_cache", "office snapshot failed: {e}");
                }
            }
            write_xlsx_bytes(target, &bytes).await
        },
    )
    .await?;
    if let Some(thread) = thread_id {
        record_xlsx_version(user_root, &response.path, thread, action_name, before_hash);
    }
    Ok(response)
}

async fn write_xlsx_bytes(
    resolved: &Path,
    bytes: &[u8],
) -> Result<OfficeXlsxWriteResponse, SerializableError> {
    if let Some(parent) = resolved.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?;
    }
    tokio::fs::write(resolved, bytes)
        .await
        .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?;
    Ok(OfficeXlsxWriteResponse {
        success: true,
        path: resolved.to_string_lossy().to_string(),
        byte_size: bytes.len() as u64,
    })
}

fn data_url_payload(data_url: &str) -> Result<String, SerializableError> {
    data_url
        .split_once(DATA_URL_MARKER)
        .map(|(_, payload)| payload.to_string())
        .ok_or_else(|| {
            SerializableError::new(codes::OFFICE_INVALID_PAYLOAD, "invalid XLSX data url")
        })
}

fn security_to_command(err: crate::security::error::SecurityError) -> SerializableError {
    SerializableError::new(codes::OFFICE_IO_FAILED, err.to_string())
}

fn record_xlsx_version(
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
            tool_name: OFFICE_XLSX_TOOL_NAME.to_string(),
            action_name: action_name.to_string(),
            before_hash,
        },
    ) {
        tracing::warn!(target: "office_version", "office_xlsx version record failed: {e}");
    }
}

#[cfg(test)]
#[path = "xlsx_commit_tests.rs"]
mod commit_tests;

#[cfg(test)]
#[path = "xlsx_tests.rs"]
mod tests;
