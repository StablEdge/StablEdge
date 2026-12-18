//! `chat_attachment_*` 域：对话**输入**附件，落地在 `{thread_id}/in/` +
//! `{thread_id}/in/manifest.json`。
//!
//! 2 条 IPC（保留原对外路径与语义）：
//!
//! - [`chat_attachment_copy_local`]：拷贝本地文件到 `in/`。
//! - [`chat_attachment_save_paste`]：保存粘贴的图片（base64）到 `in/`。
//!
//! 错误：统一走 [`super::types::chat_attachment_err`] →
//! `CHAT_ATTACHMENT_OP_FAILED`，与 `src/platform/errorCodes.ts` 同名常量
//! 一一对齐。

use crate::commands::error::{CommandResult, SerializableError};
use std::path::{Path, PathBuf};

use super::attachment_guard::validate_attachment_thread_id;
use super::manifest::{guess_mime, is_image_ext, resolve_kind, thread_in_dir};
use super::thumbnail::make_thumbnail_data_url;
use super::types::{chat_attachment_err, AttachmentRecord, TempFileRow};

// Tauri command 只在 GUI 宿主编译；落盘主体常驻，插件包裹与专注截图直接调。
#[cfg(feature = "gui")]
mod command;
#[cfg(feature = "gui")]
pub use command::*;

fn in_manifest_path(conversations_dir: &Path, thread_id: &str) -> PathBuf {
    thread_in_dir(conversations_dir, thread_id).join("manifest.json")
}

/// 绝对路径，但不带 `\\?\` 前缀：它会进附件标记、被 agent 当工具路径回传（0.4.7 日志 B4b）。
fn attachment_wire_path(path: &Path) -> std::io::Result<String> {
    let canonical = crate::runtime_bin::strip_verbatim_prefix(std::fs::canonicalize(path)?);
    Ok(canonical.to_string_lossy().to_string())
}

/// 读取 `{thread_id}/in/manifest.json`。
///
/// 失败语义：
/// - manifest.json 不存在 → 返回空 `Vec`（首次写入前的正常状态）。
/// - IO 或 JSON 解析失败 → 返回 `Err(String)`，由调用方用
///   `chat_attachment_err(OP, <step>, e)` 包装为 `CHAT_ATTACHMENT_OP_FAILED`。
///
/// **修复（评审）**：原实现用 `unwrap_or_default()` 把读失败 / JSON 损坏都
/// 吞成空 `Vec`，会让 UI 把存储损坏误判成"没有附件"。改为显式上抛。
fn read_in_manifest(conversations_dir: &Path, thread_id: &str) -> Result<Vec<TempFileRow>, String> {
    let path = in_manifest_path(conversations_dir, thread_id);
    if !path.exists() {
        return Ok(vec![]);
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| format!("read: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("parse: {e}"))
}

/// 内部辅助：写入 `{thread_id}/in/manifest.json`；错误以 `String` 形式抛出，
/// 由调用方用 `chat_attachment_err(OP, "write_manifest", e)` 包装。
fn write_in_manifest(
    conversations_dir: &Path,
    thread_id: &str,
    files: &[TempFileRow],
) -> Result<(), String> {
    let in_dir = thread_in_dir(conversations_dir, thread_id);
    std::fs::create_dir_all(&in_dir).map_err(|e| format!("mkdir: {e}"))?;
    let json = serde_json::to_string_pretty(files).map_err(|e| format!("serialize: {e}"))?;
    std::fs::write(in_manifest_path(conversations_dir, thread_id), json)
        .map_err(|e| format!("write: {e}"))
}

const COPY_LOCAL_OP: &str = "chat_attachment_copy_local";

/// [`chat_attachment_copy_local`] 的落盘主体；不依赖 `AppState`，便于单测，插件包裹也复用。
pub(crate) fn copy_local_into(
    conversations_dir: &Path,
    original_path: String,
    original_name: String,
    thread_id: String,
) -> CommandResult<AttachmentRecord> {
    const OP: &str = COPY_LOCAL_OP;
    validate_attachment_thread_id(OP, &thread_id)?;

    let src = PathBuf::from(&original_path);
    if !src.exists() {
        return Err(SerializableError::validation(format!(
            "{OP}.source: 源文件不存在: {original_path}"
        )));
    }

    let in_dir = thread_in_dir(conversations_dir, &thread_id);
    std::fs::create_dir_all(&in_dir).map_err(|e| chat_attachment_err(OP, "mkdir_in", e))?;

    let mut manifest = read_in_manifest(conversations_dir, &thread_id)
        .map_err(|e| chat_attachment_err(OP, "read_manifest", e))?;

    let id = format!(
        "tf-{}-{}",
        chrono::Utc::now().timestamp_millis(),
        &uuid::Uuid::new_v4().to_string()[..8]
    );

    let ext = original_name
        .rsplit('.')
        .next()
        .map(|e| format!(".{}", e))
        .unwrap_or_default();
    let stored_name = format!("{}{}", id, ext);
    let stored_path = in_dir.join(&stored_name);

    std::fs::copy(&src, &stored_path).map_err(|e| chat_attachment_err(OP, "copy", e))?;

    let file_size = std::fs::metadata(&stored_path)
        .map(|m| m.len() as i64)
        .unwrap_or(0);

    let mime = guess_mime(&original_name);
    let kind = resolve_kind(&original_name);
    let is_img = is_image_ext(&original_name);
    let now = chrono::Utc::now().timestamp_millis();
    // AttachmentRecord 会直接进入前端 user segment，并在下一轮作为历史图片路径
    // 交给 Sidecar。这里必须与 paste 一样返回可直接读取的稳定绝对路径，不能把
    // 相对 conversations/thread 的 manifest 路径暴露到 wire。
    let wire_path = match attachment_wire_path(&stored_path) {
        Ok(path) => path,
        Err(e) => {
            let _ = std::fs::remove_file(&stored_path);
            return Err(chat_attachment_err(OP, "canonicalize", e));
        }
    };

    manifest.push(TempFileRow {
        id: id.clone(),
        original_name: original_name.clone(),
        original_path,
        stored_name: stored_name.clone(),
        stored_path: wire_path.clone(),
        file_size,
        mime_type: mime.to_string(),
        file_kind: kind.to_string(),
        thread_id: thread_id.clone(),
        created_at: now,
        is_image: is_img,
        thumbnail_path: String::new(),
    });
    if let Err(e) = write_in_manifest(conversations_dir, &thread_id, &manifest) {
        let _ = std::fs::remove_file(&stored_path);
        return Err(chat_attachment_err(OP, "write_manifest", e));
    }

    // 长边 ≤512 的小图：输入框 chip 直接拿来当 <img src>。
    let thumb = make_thumbnail_data_url(&stored_path, &original_name);

    Ok(AttachmentRecord {
        id,
        stored_path: wire_path,
        stored_name,
        is_image: is_img,
        thumbnail_data_url: thumb,
    })
}

/// 把一段图片字节存进 `{thread_id}/in/` 并登记到 manifest；粘贴图片与专注截图共用。
///
/// 同步 IO，async 调用方放进 `spawn_blocking`。`thumbnail_data_url` 恒为空串：调用方手里已有
/// 图（粘贴的 blob: 缩略图）或只要路径，旧实现回传的整图 base64 没人用。
pub(crate) fn store_in_bytes(
    conversations_dir: &Path,
    thread_id: &str,
    raw: &[u8],
    file_name: &str,
    op: &'static str,
) -> CommandResult<AttachmentRecord> {
    validate_attachment_thread_id(op, thread_id)?;
    let image_dir = thread_in_dir(conversations_dir, thread_id);
    std::fs::create_dir_all(&image_dir).map_err(|e| chat_attachment_err(op, "mkdir_in", e))?;

    let mut manifest = read_in_manifest(conversations_dir, thread_id)
        .map_err(|e| chat_attachment_err(op, "read_manifest", e))?;

    let id = format!(
        "tf-{}-{}",
        chrono::Utc::now().timestamp_millis(),
        &uuid::Uuid::new_v4().to_string()[..8]
    );

    let ext = file_name
        .rsplit('.')
        .next()
        .map(|e| format!(".{}", e))
        .unwrap_or_else(|| ".png".to_string());
    let stored_name = format!("{}{}", id, ext);
    let stored_path = image_dir.join(&stored_name);

    let started = std::time::Instant::now();
    std::fs::write(&stored_path, raw).map_err(|e| chat_attachment_err(op, "write", e))?;
    let write_ms = started.elapsed().as_millis() as u64;

    let file_size = raw.len() as i64;
    let mime = guess_mime(file_name);
    let kind = resolve_kind(file_name);
    let is_img = is_image_ext(file_name);
    let now = chrono::Utc::now().timestamp_millis();
    let manifest_path = match attachment_wire_path(&stored_path) {
        Ok(path) => path,
        Err(e) => {
            let _ = std::fs::remove_file(&stored_path);
            return Err(chat_attachment_err(op, "canonicalize", e));
        }
    };

    manifest.push(TempFileRow {
        id: id.clone(),
        original_name: file_name.to_owned(),
        original_path: manifest_path.clone(),
        stored_name: stored_name.clone(),
        stored_path: manifest_path.clone(),
        file_size,
        mime_type: mime.to_string(),
        file_kind: kind.to_string(),
        thread_id: thread_id.to_owned(),
        created_at: now,
        is_image: is_img,
        thumbnail_path: String::new(),
    });
    if let Err(e) = write_in_manifest(conversations_dir, thread_id, &manifest) {
        let _ = std::fs::remove_file(&stored_path);
        return Err(chat_attachment_err(op, "write_manifest", e));
    }
    tracing::debug!(
        op,
        bytes = raw.len(),
        write_ms,
        elapsed_ms = started.elapsed().as_millis() as u64,
        "attachment bytes stored"
    );

    Ok(AttachmentRecord {
        id,
        stored_path: manifest_path,
        stored_name,
        is_image: is_img,
        thumbnail_data_url: String::new(),
    })
}

#[cfg(test)]
#[path = "chat_attachment_tests.rs"]
mod thread_id_tests;

#[cfg(test)]
mod tests {
    use super::attachment_wire_path;

    #[test]
    fn attachment_wire_path_is_absolute_and_sidecar_readable() {
        let root =
            std::env::temp_dir().join(format!("stabledge-attachment-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).expect("create temp attachment dir");
        let file = root.join("image.png");
        std::fs::write(&file, b"png").expect("write temp attachment");

        let wire = attachment_wire_path(&file).expect("canonical attachment path");

        assert!(std::path::Path::new(&wire).is_absolute());
        assert!(!wire.starts_with(r"\\?\"), "{wire}");
        assert_eq!(
            std::fs::read(&wire).expect("read through wire path"),
            b"png"
        );
        let _ = std::fs::remove_dir_all(root);
    }
}
