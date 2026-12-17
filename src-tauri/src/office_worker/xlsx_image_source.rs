//! Agent 插图：`xlsx_insert_image` 带 `image_path` 时，宿主先按线程的文件访问范围校验路径，
//! 再读文件、按文件头认格式，换成 `media_base64` + `mime` 交给 worker。worker 不读路径
//! （office-worker/xlsx-op-image.mjs 收到 image_path 会报 OFFICE_OP_UNSUPPORTED）。
//!
//! 相对路径、联调组别名、工作树改写由 HTTP 路由先用 `resolve_path_with_thread` 处理
//! （见 `image_paths_mut`）；这里只做范围校验和读取，界面保存和 Agent 保存都经过这里。

use std::path::Path;
use std::sync::Arc;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use tokio::sync::RwLock;

use crate::commands::error::SerializableError;
use crate::security::FileSecurityGuard;

use super::super::types::{codes, OfficeChangeSet, OfficeOp};
use super::super::worker_codes::OFFICE_OP_INVALID;

/// 单张图片上限 20 MB，与 worker 的 IMAGE_MAX_BYTES（office-worker/xlsx-image-insert.mjs）一致。
pub(crate) const XLSX_IMAGE_MAX_BYTES: u64 = 20 * 1024 * 1024;

/// (文件头, mime)：与 worker 的 MAGIC 白名单一致；WebP 另判（RIFF....WEBP）。
const IMAGE_SIGNATURES: [(&[u8], &str); 4] = [
    (&[0x89, b'P', b'N', b'G'], "image/png"),
    (&[0xFF, 0xD8, 0xFF], "image/jpeg"),
    (b"GIF8", "image/gif"),
    (b"BM", "image/bmp"),
];
const WEBP_RIFF: &[u8] = b"RIFF";
const WEBP_TAG: &[u8] = b"WEBP";
const WEBP_TAG_OFFSET: usize = 8;
const MIME_WEBP: &str = "image/webp";

/// 按文件头认图片格式；认不出返回 None（扩展名不算数）。
pub(crate) fn sniff_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if let Some((_, mime)) = IMAGE_SIGNATURES
        .iter()
        .find(|(magic, _)| bytes.starts_with(magic))
    {
        return Some(mime);
    }
    let tag_end = WEBP_TAG_OFFSET + WEBP_TAG.len();
    if bytes.starts_with(WEBP_RIFF) && bytes.get(WEBP_TAG_OFFSET..tag_end) == Some(WEBP_TAG) {
        return Some(MIME_WEBP);
    }
    None
}

/// 还没换成字节的 image_path（HTTP 路由用它先把相对路径、别名解析成绝对路径）。
pub(crate) fn image_paths_mut(
    change_set: &mut OfficeChangeSet,
) -> impl Iterator<Item = &mut String> + '_ {
    change_set.ops.iter_mut().filter_map(|op| match op {
        OfficeOp::XlsxInsertImage(image) if image.media_base64.is_none() => {
            image.image_path.as_mut()
        }
        _ => None,
    })
}

/// 把所有 image_path 换成 media_base64 + mime；没有 image_path 的 op 原样返回。
/// 任何一张图不在范围内、读不了、超限或不是支持的格式，整批报错，不调 worker。
pub(crate) async fn inline_image_paths(
    fs_guard: &Arc<RwLock<FileSecurityGuard>>,
    thread_id: Option<&str>,
    mut change_set: OfficeChangeSet,
) -> Result<OfficeChangeSet, SerializableError> {
    for op in change_set.ops.iter_mut() {
        let OfficeOp::XlsxInsertImage(image) = op else {
            continue;
        };
        let Some(path) = image.image_path.take() else {
            continue;
        };
        if image.media_base64.is_some() {
            return Err(invalid(
                "xlsx_insert_image takes either media_base64 or image_path",
            ));
        }
        let resolved = {
            let guard = fs_guard.read().await;
            guard
                .validate_path_for_thread(&path, thread_id)
                .map_err(|e| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string()))?
        };
        let (bytes, mime) = read_image(&resolved).await?;
        image.media_base64 = Some(STANDARD.encode(bytes));
        image.mime = Some(mime.to_string());
    }
    Ok(change_set)
}

async fn read_image(path: &Path) -> Result<(Vec<u8>, &'static str), SerializableError> {
    let io = |e: std::io::Error| SerializableError::new(codes::OFFICE_IO_FAILED, e.to_string());
    let meta = tokio::fs::metadata(path).await.map_err(io)?;
    if !meta.is_file() {
        return Err(invalid("xlsx_insert_image: image_path is not a file"));
    }
    check_size(meta.len())?;
    let bytes = tokio::fs::read(path).await.map_err(io)?;
    check_size(bytes.len() as u64)?;
    let mime = sniff_image_mime(&bytes).ok_or_else(|| {
        invalid("xlsx_insert_image: only PNG, JPEG, GIF, BMP and WebP images are supported")
    })?;
    Ok((bytes, mime))
}

fn check_size(len: u64) -> Result<(), SerializableError> {
    if len > XLSX_IMAGE_MAX_BYTES {
        return Err(invalid("xlsx_insert_image: image exceeds 20 MB"));
    }
    Ok(())
}

fn invalid(message: &str) -> SerializableError {
    SerializableError::new(OFFICE_OP_INVALID, message)
}

#[cfg(test)]
#[path = "xlsx_image_source_tests.rs"]
mod tests;
