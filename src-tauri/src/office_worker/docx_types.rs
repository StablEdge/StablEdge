//! DOCX 的 worker 请求 / 结果类型（office-worker `docx.*` 方法），由 types.rs 再导出。
//! inspect 结果 `DocxInspectResult` 与段落 / 表格模型仍在 types.rs。

use serde::{Deserialize, Serialize};
use specta::Type;

use super::types::OfficeChangeSet;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxApplyChangeSetParams {
    pub docx_base64: String,
    pub change_set: OfficeChangeSet,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxApplyChangeSetResult {
    pub docx_base64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type, Default)]
#[serde(rename_all = "snake_case")]
pub struct DocxCreateBlankParams {
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxCreateBlankResult {
    pub docx_base64: String,
    pub mime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxInspectParams {
    pub docx_base64: String,
}

/// `docx.unprotectedCopy`：整份字节进，去掉 w:documentProtection 后的整份字节出（宿主写成新文件）。
#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxUnprotectedCopyParams {
    pub docx_base64: String,
}

#[cfg(feature = "gui")]
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct DocxUnprotectedCopyResult {
    pub docx_base64: String,
}
