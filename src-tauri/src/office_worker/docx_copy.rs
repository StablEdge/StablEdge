//! 受保护的 docx「复制一份来改」：读原文件，交 worker 去掉 w:documentProtection，
//! 在同目录写成新文件「原名{suffix}.docx」（重名加序号），原文件只读不写。
//!
//! 只给用户在编辑器里点按钮用（`office_docx_unprotected_copy`），不是 ChangeSet op，
//! Agent 拿不到去掉保护的能力。新文件用独占创建，任何情况下都不覆盖已有文件。
//! 加密（打开密码）的文件不是 zip，worker 照常报错，不生成副本。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::io::AsyncWriteExt;
use tokio::sync::RwLock;

use crate::commands::error::SerializableError;
use crate::security::FileSecurityGuard;

use super::docx::OfficeDocxWriteResponse;
use super::types::{codes, method, DocxUnprotectedCopyParams, DocxUnprotectedCopyResult};
use super::OfficeWorkerManager;

/// 重名时最多试到「原名{suffix} (N).docx」的 N。
const MAX_COPY_INDEX: u32 = 99;
/// 第一个带序号的候选从 2 开始（不带序号的那个算第 1 份）。
const FIRST_NUMBERED_INDEX: u32 = 2;
/// 副本后缀的长度上限（字符数），前端从文案里取，如「（副本）」/ " (Copy)"。
const MAX_SUFFIX_CHARS: usize = 32;
const DOCX_EXTENSION: &str = "docx";
const FORBIDDEN_NAME_CHARS: &[char] = &['<', '>', ':', '"', '/', '\\', '|', '?', '*'];

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub struct OfficeDocxUnprotectedCopyRequest {
    /// 原文件路径（受保护的 docx）。
    pub path: String,
    /// 副本文件名后缀（界面语言的「（副本）」），拼在原名后、扩展名前。
    pub suffix: String,
}

/// 后缀只能是一段普通文字：不能为空、不能含路径分隔符或 Windows 文件名禁用字符。
pub(crate) fn valid_suffix(suffix: &str) -> bool {
    let trimmed = suffix.trim();
    !trimmed.is_empty()
        && suffix.chars().count() <= MAX_SUFFIX_CHARS
        && !suffix
            .chars()
            .any(|c| c.is_control() || FORBIDDEN_NAME_CHARS.contains(&c))
}

/// 第 index 个候选文件名：1 →「原名{suffix}.docx」，N≥2 →「原名{suffix} (N).docx」。
pub(crate) fn copy_candidate(source: &Path, suffix: &str, index: u32) -> Option<PathBuf> {
    let stem = source.file_stem()?.to_string_lossy();
    let name = if index < FIRST_NUMBERED_INDEX {
        format!("{stem}{suffix}.{DOCX_EXTENSION}")
    } else {
        format!("{stem}{suffix} ({index}).{DOCX_EXTENSION}")
    };
    Some(source.with_file_name(name))
}

fn invalid(message: impl Into<String>) -> SerializableError {
    SerializableError::new(codes::OFFICE_INVALID_PAYLOAD, message.into())
}

fn io_failed(err: impl ToString) -> SerializableError {
    SerializableError::new(codes::OFFICE_IO_FAILED, err.to_string())
}

/// 按候选名依次独占创建，返回写成的路径；全部重名时报错。
async fn write_first_free(
    fs_guard: &Arc<RwLock<FileSecurityGuard>>,
    source: &Path,
    suffix: &str,
    bytes: &[u8],
) -> Result<PathBuf, SerializableError> {
    for index in 1..=MAX_COPY_INDEX {
        let Some(candidate) = copy_candidate(source, suffix, index) else {
            return Err(invalid("source path has no file name"));
        };
        let target = {
            let guard = fs_guard.read().await;
            guard
                .validate_path(&candidate.to_string_lossy())
                .map_err(io_failed)?
        };
        let file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .await;
        let mut file = match file {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(io_failed(e)),
        };
        file.write_all(bytes).await.map_err(io_failed)?;
        file.flush().await.map_err(io_failed)?;
        return Ok(target);
    }
    Err(invalid(format!(
        "no free copy name next to {} (tried {MAX_COPY_INDEX})",
        source.display()
    )))
}

pub async fn unprotected_docx_copy(
    fs_guard: Arc<RwLock<FileSecurityGuard>>,
    worker: Arc<OfficeWorkerManager>,
    req: OfficeDocxUnprotectedCopyRequest,
) -> Result<OfficeDocxWriteResponse, SerializableError> {
    if !valid_suffix(&req.suffix) {
        return Err(invalid("invalid copy suffix"));
    }
    let source = {
        let guard = fs_guard.read().await;
        guard.validate_path(&req.path).map_err(io_failed)?
    };
    let original = tokio::fs::read(&source).await.map_err(io_failed)?;
    let params = DocxUnprotectedCopyParams {
        docx_base64: STANDARD.encode(&original),
    };
    let result: DocxUnprotectedCopyResult = worker
        .request(method::DOCX_UNPROTECTED_COPY, &params)
        .await?;
    let bytes = STANDARD
        .decode(&result.docx_base64)
        .map_err(|e| invalid(e.to_string()))?;
    let written = write_first_free(&fs_guard, &source, &req.suffix, &bytes).await?;
    Ok(OfficeDocxWriteResponse {
        success: true,
        path: written.to_string_lossy().to_string(),
        byte_size: bytes.len() as u64,
    })
}

#[cfg(test)]
#[path = "docx_copy_tests.rs"]
mod tests;
