//! 全局 Worker 包解包（Q136-A7）：经共享核心 `security::archive_extract`，上限沿用
//! `installer` 的整包 / 解压总量 / 文件数常量，错误映射回本模块已有的 `GLOBAL_WORKER_*` 码。

use std::path::Path;

use super::installer::{MAX_EXPANDED_BYTES, MAX_FILE_COUNT, MAX_PACKAGE_BYTES};
use crate::security::archive_extract::{
    self, ArchiveExtractError, ExtractLimits, DEFAULT_MAX_COMPRESSION_RATIO,
};

/// 解包上限（Q136-A7）：沿用原有的 512 MiB 整包 / 1 GiB 解压总量 / 4096 个文件（+1 给
/// `worker.json`），改为按实际写出字节计。Worker 可能带单个较大的模型或运行时文件，单文件
/// 不另设更严的上限，只受总量约束；压缩比用共享核心的默认值。
pub(super) const EXTRACT_LIMITS: ExtractLimits = ExtractLimits {
    max_entries: MAX_FILE_COUNT + 1,
    max_archive_bytes: MAX_PACKAGE_BYTES as u64,
    max_expanded_bytes: MAX_EXPANDED_BYTES,
    max_single_file_bytes: MAX_EXPANDED_BYTES,
    max_compression_ratio: Some(DEFAULT_MAX_COMPRESSION_RATIO),
};

/// 经共享核心解包（Q136-A7）：原先 `validate_archive` 只按 zip 头声明累加总量，这里
/// `io::copy` 不限长，声明 0 字节的条目可以无限写盘。失败时 `destination` 被删除。
pub(super) fn extract(bytes: &[u8], destination: &Path) -> Result<(), String> {
    archive_extract::extract_all(
        std::io::Cursor::new(bytes),
        bytes.len() as u64,
        destination,
        &EXTRACT_LIMITS,
    )
    .map_err(extract_error_message)
}

/// 复用本模块已有的错误码；压缩比异常归入解压总量超限，写盘失败沿用原先的 IO 文本。
fn extract_error_message(error: ArchiveExtractError) -> String {
    let code = match error {
        ArchiveExtractError::ArchiveTooLarge => "GLOBAL_WORKER_PACKAGE_TOO_LARGE",
        ArchiveExtractError::TooManyEntries => "GLOBAL_WORKER_TOO_MANY_FILES",
        ArchiveExtractError::FileTooLarge
        | ArchiveExtractError::ExpandedTooLarge
        | ArchiveExtractError::CompressionRatioTooHigh => "GLOBAL_WORKER_EXPANDED_TOO_LARGE",
        ArchiveExtractError::InvalidArchive => "invalid zip",
        ArchiveExtractError::UnsafePath | ArchiveExtractError::SymlinkRejected => {
            "GLOBAL_WORKER_CLOSED_FILE_SET_VIOLATION"
        }
        ArchiveExtractError::Io(error) => return error.to_string(),
    };
    code.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Q136-A7：高压缩比与虚报 size=0 的条目都按实际写出字节拦截，staging 不留残留。
    #[test]
    fn extract_rejects_bombs_by_written_bytes_and_cleans_destination() {
        use crate::security::archive_extract::test_support::{
            build_zip, forge_declared_size, zeros_entry,
        };
        use zip::CompressionMethod;
        let temp = tempfile::tempdir().unwrap();
        let ok = temp.path().join("ok");
        let small = build_zip(
            &[("worker.py", b"pass".to_vec())],
            CompressionMethod::Deflated,
        );
        extract(&small, &ok).unwrap();
        assert!(ok.join("worker.py").is_file());

        let bomb = build_zip(&[("bomb.bin", zeros_entry())], CompressionMethod::Deflated);
        let out = temp.path().join("bomb");
        assert_eq!(
            extract(&bomb, &out).unwrap_err(),
            "GLOBAL_WORKER_EXPANDED_TOO_LARGE"
        );
        assert!(!out.exists());

        let mut forged = bomb.clone();
        forge_declared_size(&mut forged, 0);
        let out = temp.path().join("forged");
        assert_eq!(
            extract(&forged, &out).unwrap_err(),
            "GLOBAL_WORKER_EXPANDED_TOO_LARGE"
        );
        assert!(!out.exists());
    }
}
