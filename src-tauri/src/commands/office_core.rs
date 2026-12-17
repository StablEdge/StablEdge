//! Office 文档的宿主主体，图形版命令和终端桥共用（不门控）：版本列表与恢复的读写校验、
//! 按扩展名检查文档、表格一次性查询（开会话 → 查 → 关会话）。外部打开在 `office_external.rs`。
//!
//! 路径边界与编辑器读写 Office 文件同一道门（`FileSecurityGuard`，不带对话 id，按全局访问范围判定）：
//! 能打开、保存的文件就能看版本、恢复版本。

use crate::commands::error::{CommandResult, SerializableError};
use crate::office_version::{
    list_all_versions, list_versions, restore_version, OfficeVersionRecord,
    OfficeVersionRestoreResponse,
};
use crate::office_worker::docx::{inspect_docx, OfficeInspectDocxRequest};
use crate::office_worker::pptx::{inspect_pptx, OfficeInspectPptxRequest};
use crate::office_worker::pptx_types::PptxInspectResult;
use crate::office_worker::types::{DocxInspectResult, XlsxInspectResult};
use crate::office_worker::xlsx::{inspect_xlsx, OfficeInspectXlsxRequest};
use crate::office_worker::xlsx_session::{close_session, open_session, query};
use crate::office_worker::xlsx_session_types::{
    XlsxCloseRequest, XlsxQuery, XlsxQueryRequest, XlsxQueryResult, XlsxSessionOpenRequest,
    XlsxSheetMeta,
};
use crate::security::error::SecurityError;
use crate::security::fs_guard::FileSecurityGuard;
use crate::state::AppState;

pub mod codes {
    pub const OFFICE_VERSION_FAILED: &str = "OFFICE_VERSION_FAILED";
}

/// 读校验：与编辑器打开 Office 文件同口径（`validate_path`，不带对话 id）。
///
/// 版本的 `thread_id` 是版本作用域（可能是 `office-manual`），不是调用方对话，不参与边界判定。
pub(crate) fn validate_readable(
    guard: &FileSecurityGuard,
    path: &str,
    op: &str,
) -> CommandResult<()> {
    guard
        .validate_path(path)
        .map(|_| ())
        .map_err(|e| boundary_denied(op, e))
}

/// 写校验：与编辑器人工保存同口径（写入前裁决 `validate_write_target`，不带对话 id）。
pub(crate) fn validate_writable(
    guard: &FileSecurityGuard,
    path: &str,
    op: &str,
) -> CommandResult<()> {
    guard
        .validate_write_target(path, None)
        .map(|_| ())
        .map_err(|e| boundary_denied(op, e))
}

fn boundary_denied(op: &str, err: SecurityError) -> SerializableError {
    version_failed(op, err.to_string())
}

pub(crate) fn version_failed(op: &str, message: impl std::fmt::Display) -> SerializableError {
    SerializableError::new(codes::OFFICE_VERSION_FAILED, format!("{op}: {message}"))
}

/// 版本列表：给了 `thread_id` 只列这个作用域，不给就列同一文件在所有作用域下的版本（编辑器口径，按时间倒序）。
pub(crate) async fn versions(
    state: &AppState,
    path: &str,
    thread_id: Option<&str>,
    op: &str,
) -> CommandResult<Vec<OfficeVersionRecord>> {
    validate_readable(&*state.fs_guard.read().await, path, op)?;
    let user_root = state.user_root();
    match thread_id {
        Some(thread_id) => list_versions(&user_root, thread_id, path),
        None => list_all_versions(&user_root, path),
    }
    .map_err(|e| version_failed(op, e))
}

/// 恢复版本。调用方须已拿住账号写锁（`account_write_guard`）。
///
/// 恢复是 `std::fs::copy` 直接覆盖目标文件，这里的写校验是唯一防线，不能省。
pub(crate) async fn restore(
    state: &AppState,
    path: &str,
    thread_id: &str,
    version_id: &str,
    op: &str,
) -> CommandResult<OfficeVersionRestoreResponse> {
    validate_writable(&*state.fs_guard.read().await, path, op)?;
    restore_version(&state.user_root(), thread_id, path, version_id)
        .map_err(|e| version_failed(op, e))
}

/// 能检查的三种 Office 文档。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OfficeKind {
    Docx,
    Xlsx,
    Pptx,
}

impl OfficeKind {
    /// 按扩展名认（不分大小写）；别的扩展名为 `None`。
    pub(crate) fn of_path(path: &str) -> Option<Self> {
        let ext = std::path::Path::new(path).extension()?.to_str()?;
        [
            ("docx", Self::Docx),
            ("xlsx", Self::Xlsx),
            ("pptx", Self::Pptx),
        ]
        .into_iter()
        .find(|(name, _)| ext.eq_ignore_ascii_case(name))
        .map(|(_, kind)| kind)
    }

    /// 线上名，即扩展名。
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Docx => "docx",
            Self::Xlsx => "xlsx",
            Self::Pptx => "pptx",
        }
    }
}

/// 检查结果（三种文档各自的结构）。
pub(crate) enum Inspected {
    Docx(Box<DocxInspectResult>),
    Xlsx(Box<XlsxInspectResult>),
    Pptx(Box<PptxInspectResult>),
}

/// 按种类检查文档；路径校验在各自的 `inspect_*` 里（与编辑器同一道门）。
pub(crate) async fn inspect(
    state: &AppState,
    kind: OfficeKind,
    path: &str,
    thread_id: Option<&str>,
) -> CommandResult<Inspected> {
    let fs_guard = state.fs_guard.clone();
    let worker = state.office_worker.clone();
    let path = path.to_owned();
    let thread_id = thread_id.map(str::to_owned);
    Ok(match kind {
        OfficeKind::Docx => {
            let request = OfficeInspectDocxRequest {
                path,
                data_url: None,
                thread_id,
            };
            Inspected::Docx(Box::new(inspect_docx(fs_guard, worker, request).await?))
        }
        OfficeKind::Xlsx => {
            let request = OfficeInspectXlsxRequest {
                path,
                data_url: None,
                thread_id,
            };
            Inspected::Xlsx(Box::new(inspect_xlsx(fs_guard, worker, request).await?))
        }
        OfficeKind::Pptx => {
            let request = OfficeInspectPptxRequest { path, thread_id };
            Inspected::Pptx(Box::new(inspect_pptx(fs_guard, worker, request).await?))
        }
    })
}

/// 表格一次性查询：开一个临时会话、查一次、关掉（查询失败也关），回查询结果和工作表清单。
pub(crate) async fn xlsx_query_once(
    state: &AppState,
    path: &str,
    xlsx_query: XlsxQuery,
) -> CommandResult<(XlsxQueryResult, Vec<XlsxSheetMeta>)> {
    let worker = state.office_worker.clone();
    let open = XlsxSessionOpenRequest {
        path: path.to_owned(),
        session_id: None,
    };
    let opened = open_session(
        state.fs_guard.clone(),
        &state.user_root(),
        worker.clone(),
        open,
    )
    .await?;
    let request = XlsxQueryRequest {
        session_id: opened.session_id.clone(),
        query: xlsx_query,
    };
    let result = query(worker.clone(), request).await;
    let close = XlsxCloseRequest {
        session_id: opened.session_id,
    };
    if let Err(error) = close_session(worker, close).await {
        tracing::warn!(target: "office_xlsx", code = %error.code, "one-shot session close failed");
    }
    Ok((result?, opened.sheets))
}

#[cfg(test)]
#[path = "office_core_tests.rs"]
mod tests;
