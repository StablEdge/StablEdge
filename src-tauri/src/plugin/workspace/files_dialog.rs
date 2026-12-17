//! 用户对话框导出 / 打开文件。
//!
//! 路径只存在于宿主侧；插件只看到 `blob_id` 或导出成功/取消结果。
//! 本模块不提供持久目录授权；后续若扩展 `files.*`，须走独立 grant 模型，
//! 不得把一次性对话框路径升级成可复用句柄。

use std::io::Write;
use std::path::{Path, PathBuf};

use super::blob_media::media_type_for_extension;
use super::{PluginWorkspaceBlobRef, PluginWorkspaceError, PluginWorkspaceService};

impl PluginWorkspaceService {
    /// 把已有 blob 原子写入用户在「另存为」对话框中选定的路径。
    pub fn export_blob_to_path(
        &self,
        instance_id: &str,
        blob_id: &str,
        destination: &str,
    ) -> Result<u64, PluginWorkspaceError> {
        self.authorized_session(instance_id, "files.dialog")?;
        let (_media_type, bytes) = self.blob_bytes_for_instance(instance_id, blob_id)?;
        let path = sanitize_export_destination(destination)?;
        atomic_write(&path, &bytes)?;
        Ok(bytes.len() as u64)
    }

    /// 把用户在「打开文件」对话框中选定的路径读入插件 blob 存储。
    pub fn open_file_from_path(
        &self,
        instance_id: &str,
        path: &str,
        extensions: &[String],
        max_bytes: u64,
    ) -> Result<PluginWorkspaceBlobRef, PluginWorkspaceError> {
        self.authorized_session(instance_id, "files.dialog")?;
        let path = Path::new(path);
        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .ok_or(PluginWorkspaceError::UnsafePath)?;
        if !extensions
            .iter()
            .any(|item| item.eq_ignore_ascii_case(&extension))
        {
            return Err(PluginWorkspaceError::UnsafePath);
        }
        let declared =
            media_type_for_extension(&extension).ok_or(PluginWorkspaceError::UnsafePath)?;
        let limit = max_bytes.min(self.blob_item_limit());
        let metadata = std::fs::metadata(path).map_err(|_| PluginWorkspaceError::NotFound)?;
        if !metadata.is_file() || metadata.len() == 0 || metadata.len() > limit {
            return Err(PluginWorkspaceError::QuotaExceeded);
        }
        let bytes = std::fs::read(path).map_err(|_| PluginWorkspaceError::NotFound)?;
        if bytes.len() as u64 > limit {
            return Err(PluginWorkspaceError::QuotaExceeded);
        }
        let filename = path
            .file_name()
            .and_then(|value| value.to_str())
            .map(|value| value.chars().take(255).collect::<String>());
        self.blob_import_bytes_with_type(instance_id, &bytes, filename.as_deref(), Some(declared))
    }
}

fn sanitize_export_destination(destination: &str) -> Result<PathBuf, PluginWorkspaceError> {
    let path = PathBuf::from(destination);
    let file_name = path.file_name().and_then(|value| value.to_str());
    if destination.trim().is_empty()
        || file_name.is_none_or(|name| name.is_empty() || name == "." || name == "..")
    {
        return Err(PluginWorkspaceError::UnsafePath);
    }
    // 对话框返回的应是普通文件路径；拒绝明显的目录目标。
    if path.exists() {
        let metadata = std::fs::metadata(&path).map_err(|_| PluginWorkspaceError::UnsafePath)?;
        if metadata.is_dir() {
            return Err(PluginWorkspaceError::UnsafePath);
        }
    }
    Ok(path)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), PluginWorkspaceError> {
    let parent = path.parent().ok_or(PluginWorkspaceError::UnsafePath)?;
    if !parent.as_os_str().is_empty() {
        std::fs::create_dir_all(parent).map_err(|_| PluginWorkspaceError::Storage)?;
    }
    let mut temporary =
        tempfile::NamedTempFile::new_in(parent).map_err(|_| PluginWorkspaceError::Storage)?;
    temporary
        .write_all(bytes)
        .map_err(|_| PluginWorkspaceError::Storage)?;
    temporary
        .as_file_mut()
        .sync_all()
        .map_err(|_| PluginWorkspaceError::Storage)?;
    let temporary_path = temporary.into_temp_path();
    replace_file(temporary_path.as_ref(), path)
}

#[cfg(not(target_os = "windows"))]
fn replace_file(source: &Path, destination: &Path) -> Result<(), PluginWorkspaceError> {
    std::fs::rename(source, destination).map_err(|_| PluginWorkspaceError::Storage)
}

#[cfg(target_os = "windows")]
fn replace_file(source: &Path, destination: &Path) -> Result<(), PluginWorkspaceError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };

    let source = source
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let destination = destination
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect::<Vec<_>>();
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            destination.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        Err(PluginWorkspaceError::Storage)
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_rejects_empty_and_directory_names() {
        assert!(sanitize_export_destination("").is_err());
        assert!(sanitize_export_destination("   ").is_err());
    }

    #[test]
    fn atomic_write_replaces_existing_contents() {
        let directory = tempfile::tempdir().expect("tempdir");
        let destination = directory.path().join("export.txt");
        std::fs::write(&destination, b"old contents").expect("seed destination");

        atomic_write(&destination, b"new contents").expect("replace destination");

        assert_eq!(
            std::fs::read(&destination).expect("read destination"),
            b"new contents"
        );
    }

    #[test]
    fn concurrent_temporary_files_have_unique_names() {
        let directory = tempfile::tempdir().expect("tempdir");
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(9));
        let handles = (0..8)
            .map(|_| {
                let directory = directory.path().to_path_buf();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    let temporary =
                        tempfile::NamedTempFile::new_in(directory).expect("concurrent temp");
                    let path = temporary.path().to_path_buf();
                    barrier.wait();
                    path
                })
            })
            .collect::<Vec<_>>();
        barrier.wait();
        let paths = handles
            .into_iter()
            .map(|handle| handle.join().expect("temp thread"))
            .collect::<std::collections::HashSet<_>>();
        assert_eq!(paths.len(), 8);
    }
}
