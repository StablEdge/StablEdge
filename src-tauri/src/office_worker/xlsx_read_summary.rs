//! Agent `office read_content` 读 xlsx（批 4，0.4.5.x，设计 §181、§721）：
//! `/secure/office/xlsx/read_summary` → worker `xlsx.readSummary`。
//!
//! 和 `read_range` 同一条路：宿主只校验路径、给临时目录、给超时；worker 按路径开临时会话，
//! 每张表只取结构（行列数、冻结、合并）和前若干个非空格（`office-worker/xlsx-read-summary.mjs`），
//! 不整本解析、不求值。不是 Tauri 命令，命令数和 specta 产物不变。

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tokio::sync::RwLock;
use tokio::time::Duration;

use crate::commands::error::SerializableError;
use crate::security::FileSecurityGuard;

use super::types::codes;
use super::xlsx_tmp::ensure_xlsx_tmp_dir;
use super::OfficeWorkerManager;

/// worker 方法名；与 `office-worker/xlsx-read-summary.mjs::METHOD_XLSX_READ_SUMMARY` 一致。
pub const METHOD_XLSX_READ_SUMMARY: &str = "xlsx.readSummary";
/// 要解压并给每张表建行索引，和 `read_range` / 会话 open 同口径。
const READ_SUMMARY_TIMEOUT: Duration = Duration::from_secs(120);

/// Python `security_proxy.office_xlsx_read_summary` 发来的请求（snake_case，同其它 `/secure/office/*`）。
#[derive(Debug, Clone, Deserialize)]
pub struct OfficeXlsxReadSummaryRequest {
    pub path: String,
    #[serde(default)]
    pub thread_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkerReadSummaryParams {
    path: String,
    tmp_dir: String,
}

/// 一个非空格：A1 地址、显示值、公式（不带 `=`）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxReadSummaryCell {
    #[serde(rename = "ref")]
    pub cell_ref: String,
    pub value: String,
    #[serde(default)]
    pub formula: Option<String>,
}

/// 一张表的摘要；`truncated` = 前 `maxCells` 个非空格之后还有。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxReadSummarySheet {
    pub sheet_id: String,
    pub name: String,
    pub visibility: String,
    pub row_count: u32,
    pub col_count: u32,
    pub freeze_rows: u32,
    pub freeze_cols: u32,
    /// 前若干个合并区的 A1 地址；总数在 `merge_count`。
    pub merges: Vec<String>,
    pub merge_count: u32,
    pub cells: Vec<XlsxReadSummaryCell>,
    pub truncated: bool,
}

/// worker 结果原样回给 Python（camelCase）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfficeXlsxReadSummaryResponse {
    /// 每张表最多列出的非空格数（worker 常量，Python 写截断说明用）。
    pub max_cells: u32,
    pub sheets: Vec<XlsxReadSummarySheet>,
}

pub async fn read_summary(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    user_root: &Path,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeXlsxReadSummaryRequest,
) -> Result<OfficeXlsxReadSummaryResponse, SerializableError> {
    let resolved = {
        let guard = fs_guard.read().await;
        guard
            .validate_path(&req.path)
            .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?
    };
    let tmp_dir = ensure_xlsx_tmp_dir(user_root).await?;
    let params = WorkerReadSummaryParams {
        path: resolved.to_string_lossy().into_owned(),
        tmp_dir: tmp_dir.to_string_lossy().into_owned(),
    };
    worker
        .request_with_timeout(METHOD_XLSX_READ_SUMMARY, &params, READ_SUMMARY_TIMEOUT)
        .await
}

#[cfg(test)]
#[path = "xlsx_read_summary_tests.rs"]
mod tests;
