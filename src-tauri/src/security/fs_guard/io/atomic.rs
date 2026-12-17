//! 宿主写盘的原子替换：同目录写临时文件、刷盘后再替换目标，文件监听与预览不会在中间
//! 时刻读到被截断的空文件或半截文件（原先 `tokio::fs::write` 先截断再写）。
//!
//! 只有"普通、可写、单链接"的已有文件与新文件走替换；以下情况退回原地写，行为与改动前
//! 完全一致：硬链接数大于 1（替换会断开链接）、只读或打不开写（保留原报错）、符号链接或
//! 重解析点（junction、OneDrive 占位文件等）、替换本身失败（文件被占用等）。
//! 临时文件名由宿主生成，固定位于目标所在目录；任何失败路径都会删除它。

use std::fs::OpenOptions;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::security::fs_guard::ATOMIC_WRITE_TEMP_PREFIX;

/// 单链接文件的链接数；大于它说明存在硬链接。
const SINGLE_LINK_COUNT: u64 = 1;
/// tracing target。
const LOG_TARGET: &str = "fs_guard";

/// 写盘方式。
#[derive(Debug, Clone, PartialEq, Eq)]
enum WritePlan {
    /// 原地截断写（旧行为）。
    InPlace(&'static str),
    /// 目标不存在：临时文件改名为目标。
    Create,
    /// 目标是可安全替换的普通文件。
    Replace(std::fs::Permissions),
}

/// 原子写入 `target`（调用方已完成路径校验并建好父目录）。
pub(super) fn write_atomically(target: &Path, content: &[u8]) -> io::Result<()> {
    let plan = plan_write(target);
    let replace_existing = match plan {
        WritePlan::InPlace(reason) => return write_in_place(target, content, reason),
        WritePlan::Create => None,
        WritePlan::Replace(permissions) => Some(permissions),
    };
    let Some(dir) = target.parent() else {
        return write_in_place(target, content, "target has no parent");
    };
    match stage_and_publish(dir, target, content, replace_existing) {
        Ok(()) => Ok(()),
        Err(error) => {
            tracing::debug!(
                target: LOG_TARGET,
                "atomic write failed, falling back to in-place write: {error}"
            );
            write_in_place(target, content, "atomic publish failed")
        }
    }
}

fn write_in_place(target: &Path, content: &[u8], reason: &str) -> io::Result<()> {
    tracing::debug!(target: LOG_TARGET, "in-place write: {reason}");
    std::fs::write(target, content)
}

fn plan_write(target: &Path) -> WritePlan {
    let metadata = match std::fs::symlink_metadata(target) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return WritePlan::Create,
        Err(_) => return WritePlan::InPlace("metadata unavailable"),
    };
    if metadata.file_type().is_symlink() || platform::is_reparse_point(&metadata) {
        return WritePlan::InPlace("symlink or reparse point");
    }
    if !metadata.is_file() {
        return WritePlan::InPlace("not a regular file");
    }
    if metadata.permissions().readonly() {
        return WritePlan::InPlace("read-only file keeps its original error");
    }
    // 不截断地以读写方式打开：打不开（无写权限、被独占）就让原地写报出原来的错误。
    let probe = match OpenOptions::new().read(true).write(true).open(target) {
        Ok(file) => file,
        Err(_) => return WritePlan::InPlace("target not writable"),
    };
    match platform::link_count(&probe, &metadata) {
        Ok(SINGLE_LINK_COUNT) => WritePlan::Replace(metadata.permissions()),
        Ok(_) => WritePlan::InPlace("hard-linked file"),
        Err(_) => WritePlan::InPlace("link count unavailable"),
    }
}

/// 失败即删除的临时文件。
struct StagedFile {
    path: PathBuf,
    published: bool,
}

impl Drop for StagedFile {
    fn drop(&mut self) {
        if !self.published {
            if let Err(error) = std::fs::remove_file(&self.path) {
                tracing::warn!(target: LOG_TARGET, "remove staged temp file failed: {error}");
            }
        }
    }
}

fn staged_path(dir: &Path) -> PathBuf {
    dir.join(format!(
        "{ATOMIC_WRITE_TEMP_PREFIX}{}",
        uuid::Uuid::new_v4().simple()
    ))
}

fn stage_and_publish(
    dir: &Path,
    target: &Path,
    content: &[u8],
    replace_existing: Option<std::fs::Permissions>,
) -> io::Result<()> {
    let path = staged_path(dir);
    // create_new：同名已存在（含符号链接）直接失败，不会写到别处。
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)?;
    let mut staged = StagedFile {
        path,
        published: false,
    };
    file.write_all(content)?;
    file.sync_all()?;
    drop(file);
    match replace_existing {
        Some(permissions) => {
            platform::copy_permissions(&staged.path, permissions);
            platform::replace(target, &staged.path)?;
        }
        None => std::fs::rename(&staged.path, target)?,
    }
    staged.published = true;
    Ok(())
}

#[cfg(windows)]
mod platform {
    use std::fs::{File, Metadata, Permissions};
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;

    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, ReplaceFileW, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_REPARSE_POINT, REPLACEFILE_IGNORE_MERGE_ERRORS,
    };

    /// Win32 宽字符串结尾。
    const WIDE_NUL: u16 = 0;
    /// Win32 BOOL 的失败值。
    const WIN32_FALSE: i32 = 0;

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(WIDE_NUL))
            .collect()
    }

    pub(super) fn is_reparse_point(metadata: &Metadata) -> bool {
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }

    pub(super) fn link_count(file: &File, _metadata: &Metadata) -> io::Result<u64> {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: 句柄在 `file` 存活期间有效（RawHandle 与 HANDLE 同为 `*mut c_void`）；
        // `info` 是合法的输出缓冲。
        let ok = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
        if ok == WIN32_FALSE {
            return Err(io::Error::last_os_error());
        }
        Ok(u64::from(info.nNumberOfLinks))
    }

    /// ReplaceFileW 自行合并原文件的 ACL、属性与创建时间，这里无需复制。
    pub(super) fn copy_permissions(_staged: &Path, _permissions: Permissions) {}

    /// 用 `staged` 替换 `target`；不留备份。共享冲突等失败多数不改动目标；无备份时的
    /// ERROR_UNABLE_TO_MOVE_REPLACEMENT 可能已移走目标，由调用方的原地写兜底重建。
    pub(super) fn replace(target: &Path, staged: &Path) -> io::Result<()> {
        let target = wide(target);
        let staged = wide(staged);
        // SAFETY: 两个路径都是以 NUL 结尾、在调用期间存活的 UTF-16 缓冲；备份名、
        // exclude、reserved 按文档传空指针。
        let ok = unsafe {
            ReplaceFileW(
                target.as_ptr(),
                staged.as_ptr(),
                std::ptr::null(),
                REPLACEFILE_IGNORE_MERGE_ERRORS,
                std::ptr::null(),
                std::ptr::null(),
            )
        };
        if ok == WIN32_FALSE {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    use std::fs::{File, Metadata, Permissions};
    use std::io;
    use std::os::unix::fs::MetadataExt;
    use std::path::Path;

    pub(super) fn is_reparse_point(_metadata: &Metadata) -> bool {
        false
    }

    pub(super) fn link_count(_file: &File, metadata: &Metadata) -> io::Result<u64> {
        Ok(metadata.nlink())
    }

    /// 尽量保留权限位；失败只记日志（属主无法在无特权时保留）。
    pub(super) fn copy_permissions(staged: &Path, permissions: Permissions) {
        if let Err(error) = std::fs::set_permissions(staged, permissions) {
            tracing::warn!(
                target: super::LOG_TARGET,
                "copy permissions to staged file failed: {error}"
            );
        }
    }

    pub(super) fn replace(target: &Path, staged: &Path) -> io::Result<()> {
        std::fs::rename(staged, target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_distinguishes_new_regular_and_hard_linked_files() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.txt");
        assert_eq!(plan_write(&target), WritePlan::Create);
        std::fs::write(&target, b"x").unwrap();
        assert!(matches!(plan_write(&target), WritePlan::Replace(_)));
        std::fs::hard_link(&target, dir.path().join("b.txt")).unwrap();
        assert_eq!(plan_write(&target), WritePlan::InPlace("hard-linked file"));
    }

    #[test]
    fn staged_name_uses_shared_prefix_in_target_dir() {
        let dir = tempfile::tempdir().unwrap();
        let staged = staged_path(dir.path());
        assert_eq!(staged.parent(), Some(dir.path()));
        let name = staged.file_name().unwrap().to_string_lossy().into_owned();
        assert!(name.starts_with(ATOMIC_WRITE_TEMP_PREFIX));
        assert!(name.len() > ATOMIC_WRITE_TEMP_PREFIX.len());
    }
}
