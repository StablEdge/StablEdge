//! Agent `office read_range`（批 4，设计附录 A.1b）：`/secure/office/xlsx/read_range` → worker `xlsx.readRange`。
//!
//! 宿主只校验路径、给临时目录、给超时；worker 按路径开临时会话（不进会话表），按表名和 A1 地址读一个区间，
//! 超过格数上限按整行截断并标 `truncated`（`office-worker/xlsx-read-range.mjs`）。不是 Tauri 命令，命令数不变。

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;
use tokio::time::Duration;

use crate::commands::error::SerializableError;
use crate::security::FileSecurityGuard;

use super::types::codes;
use super::xlsx_session_types::XlsxBlockRow;
use super::xlsx_tmp::ensure_xlsx_tmp_dir;
use super::OfficeWorkerManager;

/// worker 方法名；与 `office-worker/xlsx-read-range.mjs::METHOD_XLSX_READ_RANGE` 一致。
pub const METHOD_XLSX_READ_RANGE: &str = "xlsx.readRange";
/// 要解压并扫一遍整张表，和会话 open 同口径。
const READ_RANGE_TIMEOUT: Duration = Duration::from_secs(120);

/// Python `security_proxy.office_xlsx_read_range` 发来的请求（snake_case，同其它 `/secure/office/*`）。
#[derive(Debug, Clone, Deserialize)]
pub struct OfficeXlsxReadRangeRequest {
    pub path: String,
    /// A1 地址，如 `A1:F200`；由 worker 解析和校验。
    pub range: String,
    /// 表名或 sheetId；不传读第一张。
    #[serde(default)]
    pub sheet: Option<String>,
    #[serde(default)]
    pub thread_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkerReadRangeParams<'a> {
    path: String,
    tmp_dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    sheet: Option<&'a str>,
    range: &'a str,
}

/// worker 结果原样回给 Python（camelCase）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeXlsxReadRangeResponse {
    pub sheet_id: String,
    pub sheet_name: String,
    /// 工作簿里所有表名，按 workbook 顺序；给模型换表用。
    pub sheets: Vec<String>,
    /// 实际读的区间（截断后）。
    pub range: String,
    /// 请求的区间（归一化后）。
    pub requested: String,
    pub truncated: bool,
    pub rows: Vec<XlsxBlockRow>,
}

pub async fn read_range(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeXlsxReadRangeRequest,
) -> Result<OfficeXlsxReadRangeResponse, SerializableError> {
    let resolved = {
        let guard = fs_guard.read().await;
        guard
            .validate_path(&req.path)
            .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?
    };
    let tmp_dir = ensure_xlsx_tmp_dir(user_root).await?;
    let params = WorkerReadRangeParams {
        path: resolved.to_string_lossy().into_owned(),
        tmp_dir: tmp_dir.to_string_lossy().into_owned(),
        sheet: req.sheet.as_deref().filter(|s| !s.is_empty()),
        range: &req.range,
    };
    worker
        .request_with_timeout(METHOD_XLSX_READ_RANGE, &params, READ_RANGE_TIMEOUT)
        .await
}

#[cfg(test)]
#[path = "xlsx_read_range_tests.rs"]
mod tests;
