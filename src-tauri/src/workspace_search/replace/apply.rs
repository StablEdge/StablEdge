//! `workspace_replace_apply` 领域实现：重新校验 token + 逐文件冲突检测，
//! 本地走"临时文件 + 原子 rename"；SSH 因当前依赖库（`russh-sftp`）不提供
//! POSIX 覆盖式原子 rename，明确拒绝并返回能力错误（不做非原子的
//! 删除再重命名，避免中途失败留下已删除但未写入的半成品文件）。

use super::super::codes;
use super::super::constants::{APPLY_STATUS_CONFLICT, APPLY_STATUS_ERROR, APPLY_STATUS_OK};
use super::super::resolve::ResolvedWorkspace;
use super::super::types::{
    WorkspaceReplaceApplyFileResult, WorkspaceReplaceApplyRequest, WorkspaceReplaceApplyResult,
};
use super::engine::ReplaceEngine;
use super::token::{self, PreviewFileRecord, PreviewRecord, TakeError};
use crate::commands::error::SerializableError;
use crate::state::AppState;
use std::path::{Path, PathBuf};

fn file_result(
    path: &str,
    status: &'static str,
    message: Option<String>,
) -> WorkspaceReplaceApplyFileResult {
    WorkspaceReplaceApplyFileResult {
        path: path.to_string(),
        status: status.to_string(),
        message,
    }
}

fn temp_sibling_path(target: &Path) -> PathBuf {
    let suffix: u32 = rand::random();
    let file_name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    target.with_file_name(format!(".{file_name}.wsr-tmp-{suffix:08x}"))
}

async fn read_current(path: &Path) -> Option<(Vec<u8>, i64)> {
    let metadata = tokio::fs::metadata(path).await.ok()?;
    let mtime_ms = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let bytes = tokio::fs::read(path).await.ok()?;
    Some((bytes, mtime_ms))
}

async fn apply_one_local(
    state: &AppState,
    path: &str,
    expected: &PreviewFileRecord,
    engine: &ReplaceEngine,
) -> WorkspaceReplaceApplyFileResult {
    let validated = {
        let guard = state.fs_guard.read().await;
        match guard.validate_path(path) {
            Ok(p) => p,
            Err(e) => {
                return file_result(path, APPLY_STATUS_ERROR, Some(e.to_string()));
            }
        }
    };

    let Some((bytes, mtime_ms)) = read_current(&validated).await else {
        return file_result(
            path,
            APPLY_STATUS_CONFLICT,
            Some("file no longer exists or is unreadable".to_string()),
        );
    };
    let current_hash = token::sha256_hex(&bytes);
    if current_hash != expected.content_hash || mtime_ms != expected.mtime_ms {
        return file_result(
            path,
            APPLY_STATUS_CONFLICT,
            Some("file changed since preview".to_string()),
        );
    }

    let Ok(text) = String::from_utf8(bytes) else {
        return file_result(
            path,
            APPLY_STATUS_ERROR,
            Some("file is no longer valid UTF-8".to_string()),
        );
    };
    let updated = engine.apply(&text);
    let tmp_path = temp_sibling_path(&validated);

    if let Err(e) = tokio::fs::write(&tmp_path, updated.as_bytes()).await {
        return file_result(
            path,
            APPLY_STATUS_ERROR,
            Some(format!(
                "{}: write temp file failed: {e}",
                codes::WORKSPACE_REPLACE_APPLY_FAILED
            )),
        );
    }
    if let Err(e) = tokio::fs::rename(&tmp_path, &validated).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return file_result(
            path,
            APPLY_STATUS_ERROR,
            Some(format!(
                "{}: atomic rename failed: {e}",
                codes::WORKSPACE_REPLACE_APPLY_FAILED
            )),
        );
    }
    file_result(path, APPLY_STATUS_OK, None)
}

fn ssh_unsupported(path: &str) -> WorkspaceReplaceApplyFileResult {
    file_result(
        path,
        APPLY_STATUS_ERROR,
        Some(format!(
            "{}: SSH workspaces do not support atomic overwrite rename yet; refusing to overwrite in place",
            codes::WORKSPACE_REPLACE_UNSUPPORTED_CAPABILITY
        )),
    )
}

fn tally(results: &[WorkspaceReplaceApplyFileResult]) -> (u32, u32, u32) {
    let mut ok = 0u32;
    let mut conflict = 0u32;
    let mut error = 0u32;
    for r in results {
        match r.status.as_str() {
            APPLY_STATUS_OK => ok += 1,
            APPLY_STATUS_CONFLICT => conflict += 1,
            _ => error += 1,
        }
    }
    (ok, conflict, error)
}

pub async fn apply(
    state: &AppState,
    req: WorkspaceReplaceApplyRequest,
) -> Result<WorkspaceReplaceApplyResult, SerializableError> {
    let record: PreviewRecord = match token::take(&req.token).await {
        Ok(r) => r,
        Err(TakeError::NotFound) => {
            return Err(SerializableError::new(
                codes::WORKSPACE_REPLACE_TOKEN_INVALID,
                "unknown or already-used preview token",
            ));
        }
        Err(TakeError::Expired) => {
            return Err(SerializableError::new(
                codes::WORKSPACE_REPLACE_TOKEN_EXPIRED,
                "preview token expired; please preview again",
            ));
        }
    };

    let engine = ReplaceEngine::build(
        &record.query,
        &record.replacement,
        record.case_sensitive,
        record.whole_word,
        record.regex,
    )?;

    let mut results = Vec::with_capacity(req.selected_paths.len());
    for path in &req.selected_paths {
        let Some(file_record) = record.files.get(path) else {
            results.push(file_result(
                path,
                APPLY_STATUS_ERROR,
                Some("path was not part of the preview".to_string()),
            ));
            continue;
        };

        let result = match &record.workspace {
            ResolvedWorkspace::Local { .. } => {
                apply_one_local(state, path, file_record, &engine).await
            }
            ResolvedWorkspace::Ssh { .. } => ssh_unsupported(path),
        };
        results.push(result);
    }

    let (ok_count, conflict_count, error_count) = tally(&results);
    Ok(WorkspaceReplaceApplyResult {
        results,
        ok_count,
        conflict_count,
        error_count,
    })
}
