//! 本地文件系统读写（`fs_*`）的宿主侧 command。
//!
//! 3 条通用文本 / Data URL 读写命令，不带任何媒体 / workflow 语义，纯粹是 OS
//! 文件系统层的薄封装。文件名沿用历史名 `media_download.rs`。
//!
//! # 错误 code 设计
//!
//! [`codes::FS_OP_FAILED`]：覆盖所有 `fs_*` 命令的 IO 失败（读写 / 编解码 /
//! base64 编码等），单 code + step 入 message。`retryable: false`：IO 失败的
//! 可重试性高度依赖具体语境，上层策略层决定是否重试比宿主默认保守标记更合适。
//!
//! [`codes::FS_FILE_TOO_LARGE`]：整文件读取超过上限。整文件进 IPC 会在宿主和 WebView2
//! 各复制数份，GB 级文件会触发 Chromium OOM 直接终止进程（见
//! `docs/fix&optimize/超大文本文件恢复标签导致启动闪退-2026-10-28.md`）；宿主是最后一道
//! 防线，不依赖前端先判断大小。远程分支由 `remote::sftp::read_bytes` 的
//! `SFTP_READ_MAX_BYTES`（更小）兜底。

use crate::commands::error::{CommandResult, SerializableError, SerializableErrorDetails};
use crate::security::text_encoding::decode_text;
use crate::security::text_encoding_stream::encode_as_detected;
#[cfg(feature = "gui")]
use crate::security::text_encoding_stream::{detect_remote_encoding, encode_like_existing_file};
use base64::Engine;

/// 本文件内部的稳定错误 code。
///
/// 与前端 `src/platform/errorCodes.ts` 的同名常量**必须一一对齐**——当前为
/// P1-5 类型真相源落地前的手工对照表。
pub mod codes {
    /// 所有 `fs_*` 命令的统一失败 code。
    pub const FS_OP_FAILED: &str = "FS_OP_FAILED";
    /// 整文件读取超过上限；前端显示占位，不重试。
    pub const FS_FILE_TOO_LARGE: &str = "FS_FILE_TOO_LARGE";
}

/// `fs_read_text` 的整文件上限；与前端 `MAX_OPENABLE_TEXT_BYTES` 一致。
pub const FS_READ_TEXT_MAX_BYTES: u64 = 16 * 1024 * 1024;
/// `fs_read_as_data_url` 的整文件上限（base64 后再乘 4/3）；与前端 `MAX_DATA_URL_BYTES` 一致。
pub const FS_READ_DATA_URL_MAX_BYTES: u64 = 200 * 1024 * 1024;

/// 超过上限时返回 [`codes::FS_FILE_TOO_LARGE`]（`details.actualBytes` / `limitBytes` 供前端
/// 展示"文件过大（X / 上限 Y）"），并记 warn（只记扩展名，不记路径）。
fn ensure_within_limit(
    op: &'static str,
    path: &str,
    size: u64,
    limit: u64,
) -> Result<(), SerializableError> {
    if size <= limit {
        return Ok(());
    }
    let ext = std::path::Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("");
    tracing::warn!(op, ext, size, limit, "whole-file read rejected: too large");
    Err(SerializableError::new(
        codes::FS_FILE_TOO_LARGE,
        format!("{op}: file too large ({size} bytes, max {limit})"),
    )
    .with_details(SerializableErrorDetails {
        actual_bytes: Some(size),
        limit_bytes: Some(limit),
        ..SerializableErrorDetails::default()
    }))
}

/// 先按元信息判断大小再整文件读入本地文件。
fn read_local_capped(op: &'static str, path: &str, limit: u64) -> CommandResult<Vec<u8>> {
    let size = std::fs::metadata(path)
        .map_err(|e| fs_err(op, "stat", e))?
        .len();
    ensure_within_limit(op, path, size, limit)?;
    std::fs::read(path).map_err(|e| fs_err(op, "read", e))
}

/// 构造带 `"<op>.<step>: <e>"` 语境的 fs 域错误。
pub(crate) fn fs_err<E: std::fmt::Display>(
    op: &'static str,
    step: &'static str,
    e: E,
) -> SerializableError {
    SerializableError::new(codes::FS_OP_FAILED, format!("{op}.{step}: {e}"))
}

/// 激活工作区为 SSH 远程且路径在其白名单内时，返回负责该路径的 profile_id。
///
/// `fs_write_text` / `fs_read_text` / `fs_read_as_data_url` / `fs_read_text_head` 据此分流到 SFTP
/// （P2 分流规则与 `file_manager::fs_dispatch` 一致；本文件物理拆分归 P7，
/// 分流判定先在两处各自内联，真相源都是 fs_guard 的 remote_scope）。
pub(crate) async fn remote_profile_for(
    state: &crate::state::AppState,
    path: &str,
) -> Option<String> {
    let guard = state.fs_guard.read().await;
    let (profile_id, _root) = guard.remote_scope()?.clone();
    guard.validate_remote_path(&profile_id, path).ok()?;
    Some(profile_id)
}

pub(crate) async fn remote_sftp_for(
    state: &crate::state::AppState,
    profile_id: &str,
) -> Result<crate::remote::SftpGuard, SerializableError> {
    state
        .remote
        .sftp(profile_id)
        .await
        .map_err(crate::remote::RemoteError::into_serializable)
}

/// 把文本字符串覆盖写入指定路径；已存在的 GBK 文件按 GBK 写回，其余 UTF-8。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_write_text(
    state: tauri::State<'_, crate::state::AppState>,
    path: String,
    content: String,
) -> CommandResult<()> {
    const OP: &str = "fs_write_text";

    if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let sftp = remote_sftp_for(&state, &profile_id).await?;
        // 流式判定不受 `SFTP_READ_MAX_BYTES` 限制：整读超限时会退化成 UTF-8，把大 GBK 文件转码。
        let detected = detect_remote_encoding(&sftp, &path).await.ok().flatten();
        let bytes = encode_as_detected(detected, &content).map_err(|e| fs_err(OP, "encode", e))?;
        let written = crate::remote::sftp::write_bytes(&sftp, &path, &bytes).await;
        // 编辑器保存规则文件不经规则提案通道，须让远端规则索引缓存失效。
        {
            use crate::security::server::routes::project_instructions::remote_index_cache as rules;
            rules::invalidate_remote_index_after_fs_change(
                &profile_id,
                &path,
                rules::RemoteFsChange::FileWrite,
            );
        }
        written.map_err(crate::remote::RemoteError::into_serializable)?;
        crate::recent_edits::record(&path);
        return Ok(());
    }

    let bytes = encode_like_existing_file(std::path::Path::new(&path), &content)
        .map_err(|e| fs_err(OP, "encode", e))?;
    std::fs::write(&path, bytes).map_err(|e| fs_err(OP, "write", e))?;
    crate::recent_edits::record(&path);
    Ok(())
}

/// 读取文本文件内容（UTF-8 优先，其次 GBK；都不是则报 decode 错误）。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_read_text(
    state: tauri::State<'_, crate::state::AppState>,
    path: String,
) -> CommandResult<String> {
    const OP: &str = "fs_read_text";

    if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let sftp = remote_sftp_for(&state, &profile_id).await?;
        let bytes = crate::remote::sftp::read_bytes(&sftp, &path)
            .await
            .map_err(crate::remote::RemoteError::into_serializable)?;
        return decode_text_or_err(OP, &bytes);
    }

    let bytes = read_local_capped(OP, &path, FS_READ_TEXT_MAX_BYTES)?;
    decode_text_or_err(OP, &bytes)
}

fn decode_text_or_err(op: &'static str, bytes: &[u8]) -> CommandResult<String> {
    decode_text(bytes)
        .map(|(text, _)| text)
        .ok_or_else(|| fs_err(op, "decode", "not UTF-8 or GBK text"))
}

/// 读取本地文件并返回 `data:<mime>;base64,<data>` 形式的 Data URL。
///
/// MIME 由文件扩展名推断；未识别扩展名退化为 `application/octet-stream`。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn fs_read_as_data_url(
    state: tauri::State<'_, crate::state::AppState>,
    path: String,
) -> CommandResult<String> {
    const OP: &str = "fs_read_as_data_url";

    let bytes = if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let sftp = remote_sftp_for(&state, &profile_id).await?;
        crate::remote::sftp::read_bytes(&sftp, &path)
            .await
            .map_err(crate::remote::RemoteError::into_serializable)?
    } else {
        read_local_capped(OP, &path, FS_READ_DATA_URL_MAX_BYTES)?
    };
    let mime = match std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        // 只交给 `<img>` / 图片画布显示：图片上下文里的 SVG 不执行脚本、不加载外部资源。
        Some("svg") => "image/svg+xml",
        Some("pdf") => "application/pdf",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mov") => "video/quicktime",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        _ => "application/octet-stream",
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const OP: &str = "test_read";

    #[test]
    fn oversized_file_is_rejected_without_reading() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("huge.log");
        // 稀疏扩展：只改元信息里的长度，不真的写出 GB 级数据。
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(FS_READ_TEXT_MAX_BYTES + 1).unwrap();
        drop(file);

        let err = read_local_capped(OP, path.to_str().unwrap(), FS_READ_TEXT_MAX_BYTES)
            .expect_err("must reject oversized file");
        assert_eq!(err.code, codes::FS_FILE_TOO_LARGE);
        assert!(!err.retryable);
        let details = err.details.expect("too-large error carries sizes");
        assert_eq!(details.actual_bytes, Some(FS_READ_TEXT_MAX_BYTES + 1));
        assert_eq!(details.limit_bytes, Some(FS_READ_TEXT_MAX_BYTES));
    }

    #[test]
    fn file_at_limit_is_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ok.txt");
        std::fs::write(&path, b"hello").unwrap();

        let bytes = read_local_capped(OP, path.to_str().unwrap(), 5).unwrap();
        assert_eq!(bytes, b"hello");
        assert!(read_local_capped(OP, path.to_str().unwrap(), 4).is_err());
    }

    #[test]
    fn missing_file_reports_fs_op_failed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing.txt");
        let err = read_local_capped(OP, path.to_str().unwrap(), FS_READ_TEXT_MAX_BYTES)
            .expect_err("missing file");
        assert_eq!(err.code, codes::FS_OP_FAILED);
    }
}
