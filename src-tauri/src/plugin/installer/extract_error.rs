//! 解包失败怎么换成安装错误。从 `plugin/installer.rs` 原样搬出来的，行为没变。

use super::InstallError;
use crate::security::archive_extract::ArchiveExtractError;

/// 超限一律复用 `PLUGIN_PACKAGE_TOO_LARGE`，包体不合规复用 `PLUGIN_PACKAGE_UNREADABLE`。
pub(super) fn map_extract_error(error: ArchiveExtractError) -> InstallError {
    match error {
        ArchiveExtractError::ArchiveTooLarge
        | ArchiveExtractError::TooManyEntries
        | ArchiveExtractError::FileTooLarge
        | ArchiveExtractError::ExpandedTooLarge
        | ArchiveExtractError::CompressionRatioTooHigh => InstallError::PackageTooLarge,
        ArchiveExtractError::InvalidArchive
        | ArchiveExtractError::UnsafePath
        | ArchiveExtractError::SymlinkRejected => InstallError::InvalidPackage,
        ArchiveExtractError::Io(error) => InstallError::Io(error),
    }
}
