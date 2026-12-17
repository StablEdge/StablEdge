//! `fs_read_text_head`：只读文本文件开头一段的有界读取命令。
//!
//! 编辑器之外的调用点（聊天卡片算行号、Skill 详情预览等）只需要文件开头，整读既浪费
//! 又可能把 GB 级文件带进 IPC（见
//! `docs/fix&optimize/超大文本文件恢复标签导致启动闪退-2026-10-28.md` §12.2）。
//! 本命令无论文件多大都只读前 `max_bytes` 字节（上限 [`FS_READ_TEXT_HEAD_MAX_BYTES`]），
//! 截断点对齐 UTF-8 / GBK 字符边界，并告诉调用方是否截断、文件总大小。

use crate::commands::error::CommandResult;
use crate::commands::media_download::{fs_err, remote_profile_for, remote_sftp_for};
use crate::security::text_encoding::decode_text_prefix;
use serde::Serialize;
use std::io::Read as _;

/// 单次 head 读取的字节上限；调用方传更大的值会被钳到这里。
pub const FS_READ_TEXT_HEAD_MAX_BYTES: u64 = 4 * 1024 * 1024;
/// `max_bytes` 的下限：0 没有意义，按 1 处理。
const FS_READ_TEXT_HEAD_MIN_BYTES: u64 = 1;

/// `fs_read_text_head` 的返回形状；wire shape（snake_case）与 `FileMeta` 一致。
#[derive(Debug, Serialize, specta::Type)]
pub struct TextHead {
    /// 解码后的开头文本；截断时已去掉被切开的半个字符。
    pub text: String,
    /// 文件是否比读到的部分更长。
    pub truncated: bool,
    /// 文件总字节数（取自 stat）。
    pub total_size: u64,
}

/// 把调用方给的上限钳到 `[1, FS_READ_TEXT_HEAD_MAX_BYTES]`。
fn clamp_head_bytes(max_bytes: u64) -> u64 {
    max_bytes.clamp(FS_READ_TEXT_HEAD_MIN_BYTES, FS_READ_TEXT_HEAD_MAX_BYTES)
}

/// 本地文件：stat 拿总大小，再经 `take` 只读前 `max` 字节，绝不整读。
fn read_local_head(op: &'static str, path: &str, max: u64) -> CommandResult<(Vec<u8>, u64)> {
    let file = std::fs::File::open(path).map_err(|e| fs_err(op, "open", e))?;
    let total_size = file.metadata().map_err(|e| fs_err(op, "stat", e))?.len();
    let mut buf = Vec::with_capacity(usize::try_from(total_size.min(max)).unwrap_or(0));
    file.take(max)
        .read_to_end(&mut buf)
        .map_err(|e| fs_err(op, "read", e))?;
    Ok((buf, total_size))
}

/// 字节 → [`TextHead`]；UTF-8 优先、其次 GBK，都不是则报 decode 错误。
fn build_text_head(op: &'static str, bytes: &[u8], total_size: u64) -> CommandResult<TextHead> {
    let truncated = (bytes.len() as u64) < total_size;
    let (text, _) = decode_text_prefix(bytes, truncated)
        .ok_or_else(|| fs_err(op, "decode", "not UTF-8 or GBK text"))?;
    Ok(TextHead {
        text,
        truncated,
        total_size,
    })
}

/// 读取文本文件开头至多 `max_bytes` 字节（钳到 4 MB），返回文本、是否截断与总大小。
#[tauri::command]
#[specta::specta]
pub async fn fs_read_text_head(
    state: tauri::State<'_, crate::state::AppState>,
    path: String,
    max_bytes: u64,
) -> CommandResult<TextHead> {
    const OP: &str = "fs_read_text_head";
    let max = clamp_head_bytes(max_bytes);

    let (bytes, total_size) = if let Some(profile_id) = remote_profile_for(&state, &path).await {
        let sftp = remote_sftp_for(&state, &profile_id).await?;
        crate::remote::sftp::read_head(&sftp, &path, max)
            .await
            .map_err(crate::remote::RemoteError::into_serializable)?
    } else {
        read_local_head(OP, &path, max)?
    };
    build_text_head(OP, &bytes, total_size)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::media_download::codes;

    const OP: &str = "test_head";

    fn head_of(content: &[u8], max: u64) -> CommandResult<TextHead> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("f.txt");
        std::fs::write(&path, content).unwrap();
        let (bytes, total) = read_local_head(OP, path.to_str().unwrap(), max)?;
        build_text_head(OP, &bytes, total)
    }

    #[test]
    fn max_bytes_is_clamped() {
        assert_eq!(clamp_head_bytes(0), FS_READ_TEXT_HEAD_MIN_BYTES);
        assert_eq!(clamp_head_bytes(10), 10);
        assert_eq!(clamp_head_bytes(u64::MAX), FS_READ_TEXT_HEAD_MAX_BYTES);
    }

    #[test]
    fn small_file_is_returned_whole() {
        let head = head_of("你好\nworld".as_bytes(), 1024).unwrap();
        assert_eq!(head.text, "你好\nworld");
        assert!(!head.truncated);
        assert_eq!(head.total_size, "你好\nworld".len() as u64);
    }

    #[test]
    fn utf8_cut_inside_char_is_aligned() {
        // "a中" = 1 + 3 字节；切在"中"的第 2 字节。
        let head = head_of("a中b".as_bytes(), 3).unwrap();
        assert_eq!(head.text, "a");
        assert!(head.truncated);
        assert_eq!(head.total_size, 5);
    }

    #[test]
    fn gbk_cut_after_lead_byte_is_aligned() {
        let bytes = encoding_rs::GBK.encode("ab中文").0.into_owned();
        // a b | 中(2..4) | 文(4..6)；切在"文"的首字节之后。
        let head = head_of(&bytes, 5).unwrap();
        assert_eq!(head.text, "ab中");
        assert!(head.truncated);
        assert_eq!(head.total_size, 6);
    }

    #[test]
    fn huge_sparse_file_reads_only_the_head() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("huge.log");
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(FS_READ_TEXT_HEAD_MAX_BYTES * 4).unwrap();
        drop(file);
        let (bytes, total) = read_local_head(OP, path.to_str().unwrap(), 8).unwrap();
        assert_eq!(bytes.len(), 8);
        assert_eq!(total, FS_READ_TEXT_HEAD_MAX_BYTES * 4);
    }

    #[test]
    fn binary_is_rejected_with_fs_op_failed() {
        let err = head_of(&[0x00, 0xFF, 0xFE, 0x00, 0x81, 0x00], 4).expect_err("binary");
        assert_eq!(err.code, codes::FS_OP_FAILED);
    }

    #[test]
    fn missing_file_reports_fs_op_failed() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing.txt");
        let err = read_local_head(OP, path.to_str().unwrap(), 8).expect_err("missing");
        assert_eq!(err.code, codes::FS_OP_FAILED);
    }
}
