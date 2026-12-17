//! `workspace_replace_preview` 领域实现：定位候选文件 → 逐文件计算替换后
//! 内容 + hash/mtime + diff 预览 → 签发短期 token（apply 阶段据此重新校验）。

use super::super::codes;
use super::super::constants::{MODE_CONTENT, REPLACE_MAX_FILES, REPLACE_MAX_FILE_BYTES};
use super::super::resolve::{
    ensure_path_in_workspace, resolve_active_workspace, ResolvedWorkspace,
};
use super::super::types::{
    WorkspaceReplacePreviewFile, WorkspaceReplacePreviewRequest, WorkspaceReplacePreviewResult,
};
use super::diff::build_diff_lines;
use super::engine::ReplaceEngine;
use super::token::{self, PreviewFileRecord, PreviewRecord};
use crate::commands::error::SerializableError;
use crate::state::AppState;
use std::collections::HashMap;
use std::path::Path;

async fn candidate_paths(
    state: &AppState,
    resolved: &ResolvedWorkspace,
    req: &WorkspaceReplacePreviewRequest,
) -> Result<Vec<String>, SerializableError> {
    if let Some(selected) = &req.selected_paths {
        let mut validated = Vec::new();
        for path in selected.iter().filter(|p| !p.trim().is_empty()) {
            // 前端提供的 selectedPaths 必须逐条重新校验：不能只信任它来自
            // 我们自己此前的检索结果（需求 §5：前端不能传任意未授权根）。
            if ensure_path_in_workspace(state, resolved, path)
                .await
                .is_ok()
            {
                validated.push(path.clone());
            }
            if validated.len() >= REPLACE_MAX_FILES {
                break;
            }
        }
        return Ok(validated);
    }

    let search_req = super::super::types::WorkspaceSearchRequest {
        search_id: format!("replace-preview:{}", req.search_id),
        mode: MODE_CONTENT.to_string(),
        query: req.query.clone(),
        case_sensitive: req.case_sensitive,
        whole_word: req.whole_word,
        regex: req.regex,
        include: req.include.clone(),
        exclude: req.exclude.clone(),
        context: 0,
        limit: super::super::constants::MAX_LIMIT,
        workspace_uuid: req.workspace_uuid.clone(),
    };
    let (_never_fires_tx, cancel_rx) = tokio::sync::watch::channel(false);
    let result = match resolved {
        ResolvedWorkspace::Local { root } => {
            super::super::engine_local::run(&state.resource_dir, root, &search_req, cancel_rx)
                .await?
        }
        ResolvedWorkspace::Ssh { profile_id, root } => {
            super::super::engine_remote::run(state, profile_id, root, &search_req, cancel_rx)
                .await?
        }
    };
    Ok(result
        .files
        .into_iter()
        .map(|f| f.path)
        .take(REPLACE_MAX_FILES)
        .collect())
}

struct FileContent {
    bytes: Vec<u8>,
    mtime_ms: i64,
}

async fn read_local_file(path: &Path) -> Option<FileContent> {
    let metadata = tokio::fs::metadata(path).await.ok()?;
    if metadata.len() > REPLACE_MAX_FILE_BYTES {
        return None;
    }
    let mtime_ms = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let bytes = tokio::fs::read(path).await.ok()?;
    Some(FileContent { bytes, mtime_ms })
}

async fn read_remote_file(
    sftp: &russh_sftp::client::SftpSession,
    path: &str,
) -> Option<FileContent> {
    let meta = sftp.metadata(path).await.ok()?;
    if meta.size.unwrap_or(0) > REPLACE_MAX_FILE_BYTES {
        return None;
    }
    let mtime_ms = meta.mtime.map(|secs| secs as i64 * 1000).unwrap_or(0);
    let bytes = crate::remote::sftp::read_bytes(sftp, path).await.ok()?;
    Some(FileContent { bytes, mtime_ms })
}

fn build_preview_entry(
    path: &str,
    content: FileContent,
    engine: &ReplaceEngine,
) -> Option<(WorkspaceReplacePreviewFile, PreviewFileRecord)> {
    let text = String::from_utf8(content.bytes.clone()).ok()?;
    let hits = engine.count_hits(&text).ok()?;
    if hits == 0 {
        return None;
    }
    let updated = engine.apply(&text);
    let content_hash = token::sha256_hex(&content.bytes);
    let diff_lines = build_diff_lines(
        &text,
        &updated,
        super::super::constants::REPLACE_PREVIEW_DIFF_MAX_LINES,
    );
    Some((
        WorkspaceReplacePreviewFile {
            path: path.to_string(),
            match_count: hits as u32,
            content_hash: content_hash.clone(),
            mtime_ms: content.mtime_ms,
            preview_diff_lines: diff_lines,
        },
        PreviewFileRecord {
            content_hash,
            mtime_ms: content.mtime_ms,
        },
    ))
}

pub async fn preview(
    state: &AppState,
    window_label: &str,
    req: WorkspaceReplacePreviewRequest,
) -> Result<WorkspaceReplacePreviewResult, SerializableError> {
    if req.query.is_empty() {
        return Err(SerializableError::new(
            codes::WORKSPACE_REPLACE_INVALID_REQUEST,
            "query is required",
        ));
    }
    let engine = ReplaceEngine::build(
        &req.query,
        &req.replacement,
        req.case_sensitive,
        req.whole_word,
        req.regex,
    )?;

    let (_workspace_uuid, resolved) =
        resolve_active_workspace(state, window_label, req.workspace_uuid.as_deref()).await?;
    let paths = candidate_paths(state, &resolved, &req).await?;

    let mut files = Vec::new();
    let mut records: HashMap<String, PreviewFileRecord> = HashMap::new();

    match &resolved {
        ResolvedWorkspace::Local { root } => {
            for rel_or_abs in &paths {
                let path = Path::new(rel_or_abs);
                let Some(content) = read_local_file(path).await else {
                    continue;
                };
                if let Some((entry, record)) = build_preview_entry(rel_or_abs, content, &engine) {
                    files.push(entry);
                    records.insert(rel_or_abs.clone(), record);
                }
            }
            let _ = root; // 候选路径已在检索阶段限定于该 root 之下。
        }
        ResolvedWorkspace::Ssh { profile_id, .. } => {
            let sftp = state
                .remote
                .sftp(profile_id)
                .await
                .map_err(crate::remote::RemoteError::into_serializable)?;
            for path in &paths {
                let Some(content) = read_remote_file(&sftp, path).await else {
                    continue;
                };
                if let Some((entry, record)) = build_preview_entry(path, content, &engine) {
                    files.push(entry);
                    records.insert(path.clone(), record);
                }
            }
        }
    }

    let expires_at_ms = token::ttl_expiry();
    let token_value = token::generate_token();
    token::insert(
        token_value.clone(),
        PreviewRecord {
            workspace: resolved,
            query: req.query,
            replacement: req.replacement,
            case_sensitive: req.case_sensitive,
            whole_word: req.whole_word,
            regex: req.regex,
            files: records,
            expires_at_ms,
        },
    )
    .await;

    Ok(WorkspaceReplacePreviewResult {
        token: token_value,
        expires_at_ms,
        files,
    })
}
