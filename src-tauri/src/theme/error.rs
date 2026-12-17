//! 主题核心的错误形状。核心模块不依赖命令层；命令与网关各自把它映射成对外的错误信封。

use super::codes;
#[cfg(feature = "gui")]
use crate::security::archive_extract::ArchiveExtractError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeError {
    pub code: &'static str,
    pub message: String,
    pub retryable: bool,
    /// `UI_THEME_DISK_SPACE`：需要的字节数与当前剩余字节数。
    pub required_bytes: Option<u64>,
    pub available_bytes: Option<u64>,
}

pub type ThemeResult<T> = Result<T, ThemeError>;

impl ThemeError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            retryable: false,
            required_bytes: None,
            available_bytes: None,
        }
    }

    pub fn io(context: &str, error: impl std::fmt::Display) -> Self {
        Self {
            retryable: true,
            ..Self::new(codes::IO, format!("{context}: {error}"))
        }
    }

    #[cfg(feature = "gui")]
    pub fn disk_space(required: u64, available: u64) -> Self {
        Self {
            required_bytes: Some(required),
            available_bytes: Some(available),
            ..Self::new(
                codes::DISK_SPACE,
                format!("磁盘剩余空间不足：需要 {required} 字节，剩余 {available} 字节"),
            )
        }
    }

    #[cfg(feature = "gui")]
    pub fn cancelled() -> Self {
        Self::new(codes::CANCELLED, "导入已取消")
    }
}

impl std::fmt::Display for ThemeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for ThemeError {}

/// 解包核心的失败统一映射成主题错误码；取消由调用方先判断（取消也以 IO 错误冒出来）。
#[cfg(feature = "gui")]
pub fn from_extract(error: ArchiveExtractError) -> ThemeError {
    match error {
        ArchiveExtractError::InvalidArchive | ArchiveExtractError::ArchiveTooLarge => {
            ThemeError::new(codes::PACKAGE_INVALID, "主题包无法解析")
        }
        ArchiveExtractError::TooManyEntries => {
            ThemeError::new(codes::TOO_MANY_ENTRIES, "主题包条目数超过上限")
        }
        ArchiveExtractError::FileTooLarge | ArchiveExtractError::ExpandedTooLarge => {
            ThemeError::new(codes::ASSETS_TOO_LARGE, "主题包解压后超过允许大小")
        }
        ArchiveExtractError::CompressionRatioTooHigh => {
            ThemeError::new(codes::COMPRESSION_RATIO, "主题包条目的压缩比超过上限")
        }
        ArchiveExtractError::UnsafePath => {
            ThemeError::new(codes::ENTRY_UNSAFE, "主题包包含不安全路径")
        }
        ArchiveExtractError::SymlinkRejected => {
            ThemeError::new(codes::ENTRY_SYMLINK, "主题包包含符号链接")
        }
        ArchiveExtractError::Io(error) => ThemeError::io("解包写盘失败", error),
    }
}
