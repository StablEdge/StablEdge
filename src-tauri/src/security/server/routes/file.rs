//! `/secure/file/*` 路由族——所有调用经 [`FileSecurityGuard`] 校验。
//!
//! 3 个路由：
//! - `POST /secure/file/read` → [`file_read`]
//! - `POST /secure/file/write` → [`file_write`]
//! - `POST /secure/file/list` → [`file_list`]
//!
//! 路径字面量与 P7-5 之前完全一致；DTO 仍在 [`super::super::types`]，
//! `resolve_path_with_thread` 仍在 [`super::super::extractors`]。

use super::super::extractors::resolve_path_with_thread;
use super::super::types::{AgentOutputInfo, FileWriteResponse};
use super::super::SecurityState;
use crate::security::error::SecurityError;
use crate::security::fs_guard::{
    FileEntry, FileReadRangeOptions, FileReadResult, FILE_LIST_MAX_DEPTH, FILE_LIST_MAX_ENTRIES,
    FILE_READ_MAX_LINES, FILE_READ_RANGE_MAX_BYTES,
};
use crate::security::redaction::redact_display;
use crate::security::text_encoding_stream::encode_for_agent_write;
use axum::{extract::State, Json};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};

/// `skill(copy_file)` 单文件上限与 Python `SKILL_COPY_MAX_BYTES` 对齐。
const FILE_WRITE_PAYLOAD_MAX_BYTES: usize = 20 * 1024 * 1024;
/// 20 MiB 二进制经 base64 后约 26.7 MiB；为 JSON 字段留出少量固定余量。
pub(crate) const FILE_WRITE_BODY_MAX_BYTES: usize = 28 * 1024 * 1024;

#[derive(Deserialize)]
pub(crate) struct FileReadRequest {
    path: String,
    encoding: Option<String>,
    thread_id: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
    max_bytes: Option<usize>,
}

/// `content` 与 `content_base64` 二选一：后者是技能附带文件复制
/// （`skill(action='copy_file')`）的通道——脚本、图片、Office 模板不都是 UTF-8，
/// 塞进文本字段会被编码毁掉。两者都走同一条路径裁决，可写范围不变。
#[derive(Deserialize)]
pub(crate) struct FileWriteRequest {
    path: String,
    content: Option<String>,
    content_base64: Option<String>,
    thread_id: Option<String>,
}

impl FileWriteRequest {
    fn payload(&self) -> Result<Vec<u8>, SecurityError> {
        let payload = match (&self.content, &self.content_base64) {
            (Some(_), Some(_)) => Err(SecurityError::Validation(
                "content 与 content_base64 只能给一个".to_string(),
            )),
            (Some(text), None) => Ok(text.as_bytes().to_vec()),
            (None, Some(encoded)) => BASE64_STANDARD.decode(encoded).map_err(|e| {
                SecurityError::Validation(format!("content_base64 不是合法 base64：{e}"))
            }),
            (None, None) => Err(SecurityError::Validation(
                "缺少 content 或 content_base64".to_string(),
            )),
        }?;
        if payload.len() > FILE_WRITE_PAYLOAD_MAX_BYTES {
            return Err(SecurityError::Validation(format!(
                "文件内容超过 {} 字节上限",
                FILE_WRITE_PAYLOAD_MAX_BYTES
            )));
        }
        Ok(payload)
    }
}

#[derive(Deserialize)]
pub(crate) struct FileListRequest {
    path: String,
    recursive: Option<bool>,
    thread_id: Option<String>,
    max_depth: Option<usize>,
    max_entries: Option<usize>,
}

#[derive(Serialize)]
pub(crate) struct FileListResponse {
    entries: Vec<FileEntry>,
    truncated: bool,
    max_depth: usize,
    max_entries: usize,
}

/// `POST /secure/file/read` — 读取文件内容。
///
/// - **调用方**：sidecar (`security_proxy.file_read`)
/// - **安全守卫**：`FileSecurityGuard::read_file_with_encoding`（路径白名单 + 穿越检测）
/// - **请求体**：`{ path, encoding?, thread_id? }`
/// - **响应**：`{ content: String }`
/// - **风险**：`thread_id` 为空时使用默认 CWD（conversations 根目录）
pub(crate) async fn file_read(
    State(state): State<SecurityState>,
    Json(req): Json<FileReadRequest>,
) -> Result<Json<FileReadResult>, SecurityError> {
    let bounded = req.offset.is_some() || req.limit.is_some() || req.max_bytes.is_some();
    let offset = req.offset.unwrap_or(0);
    let limit = req
        .limit
        .filter(|value| *value > 0)
        .map(|value| value.min(FILE_READ_MAX_LINES));
    let max_bytes = req
        .max_bytes
        .unwrap_or(FILE_READ_RANGE_MAX_BYTES)
        .clamp(1, FILE_READ_RANGE_MAX_BYTES);
    // SSH 远程工作区：命中远程白名单的路径走 SFTP（必须先于本地 CWD 解析，
    // 见 file_remote 模块说明）。
    if let Some(target) =
        super::file_remote::try_remote(&state, &req.path, req.thread_id.as_deref()).await
    {
        let content = super::file_remote::read_text(&state, &target).await?;
        return Ok(Json(slice_text_range(
            content, offset, limit, max_bytes, bounded,
        )));
    }
    let effective_path =
        resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    tracing::debug!(
        "file_read: {} -> {} encoding={:?}",
        redact_display(&req.path),
        redact_display(&effective_path),
        req.encoding
    );
    let guard = state.fs_guard.read().await;
    let result = guard
        .read_file_range_with_encoding(
            &effective_path,
            req.encoding.as_deref(),
            req.thread_id.as_deref(),
            FileReadRangeOptions {
                offset,
                limit,
                max_bytes,
                bounded,
            },
        )
        .await?;
    Ok(Json(result))
}

/// `POST /secure/file/write` — 写入文件。
///
/// - **调用方**：sidecar (`security_proxy.file_write`)
/// - **安全守卫**：`FileSecurityGuard::write_file_bytes`
/// - **请求体**：`{ path, content | content_base64, thread_id? }`
/// - **响应**：`{ success: bool, agent_output?: { file_name, stored_path, file_size } }`
///
/// 若写入路径位于 conversations `out/` 目录，响应中附带 `agent_output` 以供
/// 前端展示输出产物卡片。
pub(crate) async fn file_write(
    State(state): State<SecurityState>,
    Json(req): Json<FileWriteRequest>,
) -> Result<Json<FileWriteResponse>, SecurityError> {
    if crate::security::rule_proposal::io::is_project_instructions_path(&req.path) {
        return Err(SecurityError::Unauthorized(format!(
            "{}: project instruction files must use the rule proposal gateway",
            crate::security::rule_proposal::constants::ERROR_BYPASS_DENIED
        )));
    }
    let mut payload = req.payload()?;
    // SSH 远程工作区：走 SFTP 覆盖写（远端无 edit_cache 快照 / agent_output 卡片）。
    if let Some(target) =
        super::file_remote::try_remote(&state, &req.path, req.thread_id.as_deref()).await
    {
        match req.content.as_deref() {
            Some(text) => super::file_remote::write_text(&state, &target, text).await?,
            None => super::file_remote::write_bytes(&state, &target, &payload).await?,
        }
        crate::recent_edits::record(&target.path);
        return Ok(Json(FileWriteResponse {
            success: true,
            agent_output: None,
        }));
    }
    let effective_path =
        resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    tracing::debug!(
        "file_write: {} -> {} thread_id={:?}",
        redact_display(&req.path),
        redact_display(&effective_path),
        req.thread_id.as_deref().map(redact_display)
    );
    // 文本写入才统计增删行，二进制不读旧内容；旧文件过大时 before 为 None，跳过统计。
    let mut before_text_write: Option<Vec<u8>> = None;
    if let Some(text) = req.content.as_deref() {
        let encoded = encode_for_agent_write(&effective_path, text).await;
        let encoded = encoded.map_err(SecurityError::Validation)?;
        (payload, before_text_write) = (encoded.bytes, encoded.before);
    }

    // 写前钩子：若目标是已存在的源文件，把其改前内容拷到 `.cache`（本轮首次改写
    // 才存一份），供"取消 agent 改动"一键还原（best-effort：失败仅记日志，不阻断写入）。
    if let Some(thread_id) = req.thread_id.as_deref() {
        let target = std::path::PathBuf::from(&effective_path);
        let user_root = state.user_root();
        if let Err(e) =
            crate::edit_cache::snapshot_before_write_async(&user_root, thread_id, &target).await
        {
            tracing::warn!(
                target: "edit_cache",
                "snapshot before write failed (path_len={}): {e}",
                effective_path.len()
            );
        }
    }

    let guard = state.fs_guard.read().await;
    let resolved = guard
        .write_file_bytes(&effective_path, &payload, req.thread_id.as_deref())
        .await?;
    drop(guard);
    crate::recent_edits::record(&resolved.to_string_lossy());

    if let (Some(thread_id), Some(before)) = (req.thread_id.as_deref(), before_text_write) {
        let target = std::path::PathBuf::from(&effective_path);
        if let Err(e) = crate::edit_cache::record_write_churn_async(
            &state.user_root(),
            thread_id,
            &target,
            before,
            payload.clone(),
        )
        .await
        {
            tracing::warn!(target: "edit_cache", "record write churn failed: {e}");
        }
    }

    let conversations_dir = state.conversations_dir();
    let conversations_norm = conversations_dir
        .canonicalize()
        .unwrap_or(conversations_dir);
    let agent_output = if resolved.starts_with(&conversations_norm) {
        let file_name = resolved
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let file_size = tokio::fs::metadata(&resolved)
            .await
            .map(|m| m.len())
            .unwrap_or(0);
        let rel = resolved
            .strip_prefix(&conversations_norm)
            .map(|r| r.to_string_lossy().to_string())
            .unwrap_or_else(|_| resolved.to_string_lossy().to_string());
        Some(AgentOutputInfo {
            file_name,
            stored_path: rel,
            file_size,
        })
    } else {
        None
    };

    Ok(Json(FileWriteResponse {
        success: true,
        agent_output,
    }))
}

/// `POST /secure/file/list` — 列出目录内容。
///
/// - **调用方**：sidecar (`security_proxy.file_list`)
/// - **安全守卫**：`FileSecurityGuard::list_dir`
/// - **请求体**：`{ path, recursive?, thread_id? }`
/// - **响应**：`FileEntry[]`
pub(crate) async fn file_list(
    State(state): State<SecurityState>,
    Json(req): Json<FileListRequest>,
) -> Result<Json<FileListResponse>, SecurityError> {
    let max_depth = req
        .max_depth
        .unwrap_or(FILE_LIST_MAX_DEPTH)
        .min(FILE_LIST_MAX_DEPTH);
    let max_entries = req
        .max_entries
        .unwrap_or(FILE_LIST_MAX_ENTRIES)
        .clamp(1, FILE_LIST_MAX_ENTRIES);
    // SSH 远程工作区：走 SFTP 列目录（只列一层，recursive 不生效）。
    if let Some(target) =
        super::file_remote::try_remote(&state, &req.path, req.thread_id.as_deref()).await
    {
        let mut entries = super::file_remote::list_dir(&state, &target).await?;
        let truncated = entries.len() >= max_entries;
        entries.truncate(max_entries);
        return Ok(Json(FileListResponse {
            entries,
            truncated,
            max_depth: 0,
            max_entries,
        }));
    }
    let effective_path =
        resolve_path_with_thread(&state, &req.path, req.thread_id.as_deref()).await?;
    tracing::debug!(
        "file_list: {} -> {}",
        redact_display(&req.path),
        redact_display(&effective_path)
    );
    let guard = state.fs_guard.read().await;
    let result = guard
        .list_dir_bounded(
            &effective_path,
            req.recursive.unwrap_or(false),
            req.thread_id.as_deref(),
            max_depth,
            max_entries,
        )
        .await?;
    Ok(Json(FileListResponse {
        entries: result.entries,
        truncated: result.truncated,
        max_depth,
        max_entries,
    }))
}

fn slice_text_range(
    content: String,
    offset: usize,
    limit: Option<usize>,
    max_bytes: usize,
    bounded: bool,
) -> FileReadResult {
    if !bounded && offset == 0 && limit.is_none() {
        let returned_lines = content.split('\n').count();
        return FileReadResult {
            content,
            start_line: 0,
            returned_lines,
            truncated: false,
            next_offset: None,
        };
    }

    let lines = content.split('\n').collect::<Vec<_>>();
    if offset >= lines.len() {
        return FileReadResult {
            content: String::new(),
            start_line: offset,
            returned_lines: 0,
            truncated: false,
            next_offset: None,
        };
    }
    let end = limit
        .map(|value| offset.saturating_add(value).min(lines.len()))
        .unwrap_or(lines.len());
    let mut selected = lines[offset..end].join("\n");
    let mut byte_truncated = false;
    if selected.len() > max_bytes {
        let mut boundary = max_bytes;
        while boundary > 0 && !selected.is_char_boundary(boundary) {
            boundary -= 1;
        }
        selected.truncate(boundary);
        byte_truncated = true;
    }
    let returned_lines = if selected.is_empty() {
        1
    } else {
        selected.split('\n').count()
    };
    let truncated = byte_truncated || end < lines.len();
    FileReadResult {
        content: selected,
        start_line: offset,
        returned_lines,
        truncated,
        next_offset: if truncated && !byte_truncated {
            Some(offset.saturating_add(returned_lines))
        } else {
            None
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_text_range_reports_continuation_without_cutting_utf8() {
        let result = slice_text_range("零\n一\n二".to_string(), 1, Some(1), 64, true);
        assert_eq!(result.content, "一");
        assert_eq!(result.start_line, 1);
        assert_eq!(result.returned_lines, 1);
        assert!(result.truncated);
        assert_eq!(result.next_offset, Some(2));

        let byte_limited = slice_text_range("中文内容".to_string(), 0, Some(1), 4, true);
        assert_eq!(byte_limited.content, "中");
        assert!(byte_limited.truncated);
        assert_eq!(byte_limited.next_offset, None);
    }

    #[test]
    fn binary_write_payload_accepts_skill_images_over_axum_default_limit() {
        let bytes = vec![0x5a; 2_200_000];
        let request = FileWriteRequest {
            path: "assets/theme-style-grid.png".to_string(),
            content: None,
            content_base64: Some(BASE64_STANDARD.encode(&bytes)),
            thread_id: Some("thread-test".to_string()),
        };
        assert_eq!(request.payload().unwrap(), bytes);
    }

    #[test]
    fn binary_write_payload_keeps_the_declared_skill_copy_ceiling() {
        let bytes = vec![0; FILE_WRITE_PAYLOAD_MAX_BYTES + 1];
        let request = FileWriteRequest {
            path: "too-large.bin".to_string(),
            content: None,
            content_base64: Some(BASE64_STANDARD.encode(bytes)),
            thread_id: None,
        };
        assert!(matches!(
            request.payload(),
            Err(SecurityError::Validation(message)) if message.contains("超过")
        ));
    }
}
