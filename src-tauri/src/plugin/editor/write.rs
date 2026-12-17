//! 插件编辑器写回（E4）：只写打开时绑定的文件；落盘前比对打开时的指纹，原子替换。
//!
//! 指纹 = 大小 + 修改时间 + sha256。大小或修改时间变了直接判冲突，不再读盘；两者都相同时
//! 再算 sha256，避免「同一秒内被改两次、修改时间分辨率不够」漏判。

use std::io::Write;
use std::path::Path;
use std::time::SystemTime;

use sha2::{Digest, Sha256};

use crate::plugin::workspace::{PluginEditorError, PluginWorkspaceError};

/// 打开或上次写回时文件的状态；插件不可见，只存在宿主侧记录里。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocumentFingerprint {
    pub size: u64,
    pub modified: Option<SystemTime>,
    pub sha256: [u8; 32],
}

impl DocumentFingerprint {
    /// 用已经读到的字节和当前元数据生成指纹；调用方保证 `bytes` 就是 `path` 的内容。
    pub fn of(path: &Path, bytes: &[u8]) -> Result<Self, PluginEditorError> {
        let metadata = std::fs::metadata(path).map_err(|_| PluginEditorError::PathDenied)?;
        Ok(Self {
            size: bytes.len() as u64,
            modified: metadata.modified().ok(),
            sha256: Sha256::digest(bytes).into(),
        })
    }
}

/// 文件自打开（或上次写回）后是否未被别处改动。
fn unchanged_since(path: &Path, expected: &DocumentFingerprint) -> Result<bool, PluginEditorError> {
    let metadata = std::fs::metadata(path).map_err(|_| PluginEditorError::PathDenied)?;
    if !metadata.is_file()
        || metadata.len() != expected.size
        || metadata.modified().ok() != expected.modified
    {
        return Ok(false);
    }
    let current = std::fs::read(path).map_err(|_| PluginEditorError::PathDenied)?;
    let digest: [u8; 32] = Sha256::digest(&current).into();
    Ok(digest == expected.sha256)
}

/// 校验指纹后用同目录临时文件 + 替换写入，返回新指纹。
///
/// 写到一半失败时原文件保持不变；替换后文件的 ACL 继承目录，不保留原文件的特殊权限。
pub fn write_back(
    path: &Path,
    expected: &DocumentFingerprint,
    bytes: &[u8],
) -> Result<DocumentFingerprint, PluginEditorError> {
    if !unchanged_since(path, expected)? {
        return Err(PluginEditorError::WriteConflict);
    }
    let parent = path.parent().ok_or(PluginEditorError::PathDenied)?;
    let storage = |_: std::io::Error| PluginEditorError::Workspace(PluginWorkspaceError::Storage);
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(storage)?;
    temporary.write_all(bytes).map_err(storage)?;
    temporary.as_file_mut().sync_all().map_err(storage)?;
    temporary
        .persist(path)
        .map_err(|_| PluginEditorError::Workspace(PluginWorkspaceError::Storage))?;
    DocumentFingerprint::of(path, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(content: &[u8]) -> (tempfile::TempDir, std::path::PathBuf, DocumentFingerprint) {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join("doc.md");
        std::fs::write(&path, content).expect("write");
        let fingerprint = DocumentFingerprint::of(&path, content).expect("fingerprint");
        (dir, path, fingerprint)
    }

    #[test]
    fn write_back_replaces_content_and_returns_new_fingerprint() {
        let (_dir, path, fingerprint) = fixture(b"# old");
        let next = write_back(&path, &fingerprint, b"# new content").expect("write");
        assert_eq!(std::fs::read(&path).unwrap(), b"# new content");
        assert_eq!(next.size, 13);
        assert_ne!(next.sha256, fingerprint.sha256);
        // 用新指纹可以连续保存。
        write_back(&path, &next, b"# third").expect("second write");
    }

    #[test]
    fn write_back_rejects_file_changed_elsewhere() {
        let (_dir, path, fingerprint) = fixture(b"# old");
        std::fs::write(&path, b"# changed by agent").expect("external write");
        assert!(matches!(
            write_back(&path, &fingerprint, b"# plugin"),
            Err(PluginEditorError::WriteConflict)
        ));
        assert_eq!(std::fs::read(&path).unwrap(), b"# changed by agent");
    }

    #[test]
    fn write_back_rejects_same_size_content_change() {
        let (_dir, path, mut fingerprint) = fixture(b"abc");
        // 模拟修改时间分辨率不够：大小和时间都相同，只有内容不同。
        fingerprint.sha256 = Sha256::digest(b"xyz").into();
        assert!(matches!(
            write_back(&path, &fingerprint, b"new"),
            Err(PluginEditorError::WriteConflict)
        ));
    }

    #[test]
    fn write_back_reports_deleted_file_as_path_denied() {
        let (_dir, path, fingerprint) = fixture(b"abc");
        std::fs::remove_file(&path).expect("remove");
        assert!(matches!(
            write_back(&path, &fingerprint, b"new"),
            Err(PluginEditorError::PathDenied)
        ));
    }
}
