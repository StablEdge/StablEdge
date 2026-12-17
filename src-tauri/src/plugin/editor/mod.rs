//! 插件编辑器的宿主侧文件访问：路径只由宿主校验与持有，插件只拿到文档 blob 与显示名。

pub mod codes;
pub mod write;

use std::path::{Path, PathBuf};

use crate::plugin::workspace::{PluginEditorError, PluginWorkspaceError};
use crate::security::FileSecurityGuard;

/// fs_guard 校验后的本地文档。
#[derive(Debug, Clone)]
pub struct ResolvedEditorDocument {
    pub path: PathBuf,
    pub display_name: String,
}

/// 经 fs_guard 规范化并确认是普通文件；远程路径由调用方先行拒绝。
pub fn resolve_document(
    guard: &FileSecurityGuard,
    raw_path: &str,
) -> Result<ResolvedEditorDocument, PluginEditorError> {
    let path = guard
        .validate_path(raw_path)
        .map_err(|_| PluginEditorError::PathDenied)?;
    if !path.is_file() {
        return Err(PluginEditorError::PathDenied);
    }
    let display_name = display_name_of(&path).ok_or(PluginEditorError::PathDenied)?;
    Ok(ResolvedEditorDocument { path, display_name })
}

/// 只取文件名，不带目录：插件不应得知用户的目录结构。
pub fn display_name_of(path: &Path) -> Option<String> {
    path.file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// 先按元数据判大小，超过 blob 单项上限就不读进内存。
pub fn read_document(path: &Path, item_limit: u64) -> Result<Vec<u8>, PluginEditorError> {
    let size = std::fs::metadata(path)
        .map_err(|_| PluginEditorError::PathDenied)?
        .len();
    if size > item_limit {
        return Err(PluginWorkspaceError::BlobItemTooLarge {
            actual_bytes: size,
            limit_bytes: item_limit,
        }
        .into());
    }
    std::fs::read(path).map_err(|_| PluginEditorError::PathDenied)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_name_drops_directories() {
        assert_eq!(
            display_name_of(Path::new("C:/Users/me/docs/readme.md")).as_deref(),
            Some("readme.md")
        );
        assert_eq!(display_name_of(Path::new("/")), None);
    }

    #[test]
    fn read_document_refuses_files_over_limit_before_reading() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("big.md");
        std::fs::write(&path, b"0123456789").expect("write");
        assert!(matches!(
            read_document(&path, 4),
            Err(PluginEditorError::Workspace(
                PluginWorkspaceError::BlobItemTooLarge { .. }
            ))
        ));
        assert_eq!(read_document(&path, 64).expect("read"), b"0123456789");
    }

    #[test]
    fn read_document_reports_missing_file_as_path_denied() {
        let dir = tempfile::tempdir().expect("dir");
        assert!(matches!(
            read_document(&dir.path().join("missing.md"), 64),
            Err(PluginEditorError::PathDenied)
        ));
    }
}
