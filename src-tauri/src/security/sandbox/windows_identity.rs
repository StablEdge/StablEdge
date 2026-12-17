//! 每个工作区一个固定的 AppContainer 身份（仅 Windows）。
//!
//! profile 名 = 前缀 + 工作区规范化路径 SHA-256 的前 32 位十六进制，和 wfp-helper 的
//! `valid_profile_name` 同一格式，不改联网助手协议。规范化先 `canonicalize`（解开联接与 8.3 短名，
//! 同一目录的不同写法落到同一个身份），再去掉 `\\?\`、尾部分隔符并转小写（NTFS 默认不区分大小写）。
//! 同一工作区的持久授权只铺一次，靠的就是身份固定；SID 由名字派生，换机器、重装都一样。
//!
//! 文件身份（卷序列号 + 文件号）记进授权登记：工作区被移走或改名后，启动清理按它找到新位置再撤授权。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FileIdType, GetFileInformationByHandle, GetFinalPathNameByHandleW, OpenFileById,
    BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_DESCRIPTOR,
    FILE_ID_DESCRIPTOR_0, FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE,
    FILE_SHARE_MODE, FILE_SHARE_READ, FILE_SHARE_WRITE, GETFINALPATHNAMEBYHANDLE_FLAGS,
    OPEN_EXISTING, VOLUME_NAME_DOS,
};

/// 固定 profile 名前缀（与 wfp-helper 的 `PROFILE_NAME_PREFIX` 一致）。
pub(super) const PROFILE_PREFIX: &str = "stabledge.skill-script.";
/// profile 名里哈希的十六进制位数（wfp-helper 只认 32 位）。
const PROFILE_HASH_HEX_DIGITS: usize = 32;
const VERBATIM_PREFIX: &str = r"\\?\";
const VERBATIM_UNC_PREFIX: &str = r"\\?\UNC\";
const UNC_PREFIX: &str = r"\\";
/// `GetFinalPathNameByHandleW` 的缓冲区（长路径上限，UTF-16 单元）。
const MAX_PATH_UNITS: usize = 32_768;
/// 文件号高 32 位的移位。
const HIGH_WORD_SHIFT: u32 = 32;

/// 一个工作区的固定身份。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct WorkspaceIdentity {
    /// 规范化后的比较键（小写、无 `\\?\`、无尾分隔符）。
    pub key: String,
    /// `canonicalize` 的结果（`\\?\` 形式），遍历与 ACL 读写都用它，长路径也能打开。
    pub path: PathBuf,
    /// 比较键的完整 SHA-256（十六进制），授权登记的文件名。
    pub digest: String,
    pub profile_name: String,
}

impl WorkspaceIdentity {
    pub(super) fn resolve(workspace: &Path) -> std::io::Result<Self> {
        let path = std::fs::canonicalize(workspace)?;
        Ok(Self::from_canonical(path))
    }

    /// 已规范化的路径（登记里记下的、`OpenFileById` 找回的）直接建身份。
    pub(super) fn from_canonical(path: PathBuf) -> Self {
        let key = comparable(&path);
        let digest = digest_hex(&key);
        let profile_name = profile_name_for(&digest);
        Self {
            key,
            path,
            digest,
            profile_name,
        }
    }
}

/// 不访问文件系统的那部分规范化：去 `\\?\`（UNC 还原成 `\\`）、统一分隔符、去尾分隔符、转小写。
pub(super) fn comparable(path: &Path) -> String {
    let text = path.to_string_lossy().replace('/', "\\");
    let stripped = match text.strip_prefix(VERBATIM_UNC_PREFIX) {
        Some(rest) => format!("{UNC_PREFIX}{rest}"),
        None => text
            .strip_prefix(VERBATIM_PREFIX)
            .unwrap_or(&text)
            .to_owned(),
    };
    stripped.trim_end_matches('\\').to_lowercase()
}

pub(super) fn digest_hex(key: &str) -> String {
    Sha256::digest(key.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(super) fn profile_name_for(digest: &str) -> String {
    let short = digest.get(..PROFILE_HASH_HEX_DIGITS).unwrap_or(digest);
    format!("{PROFILE_PREFIX}{short}")
}

/// 卷序列号 + 文件号：目录被移动、改名后不变，用来找回工作区的新位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct FileIdentity {
    pub volume_serial: u32,
    pub file_index: u64,
}

struct OwnedHandle(HANDLE);

impl Drop for OwnedHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

fn share_all() -> FILE_SHARE_MODE {
    FILE_SHARE_MODE(FILE_SHARE_READ.0 | FILE_SHARE_WRITE.0 | FILE_SHARE_DELETE.0)
}

fn open_attributes(path: &Path) -> std::io::Result<OwnedHandle> {
    let wide = super::windows_acl_edit::wide(path.as_os_str());
    let handle = unsafe {
        CreateFileW(
            PCWSTR(wide.as_ptr()),
            FILE_READ_ATTRIBUTES.0,
            share_all(),
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            None,
        )
    }
    .map_err(std::io::Error::other)?;
    Ok(OwnedHandle(handle))
}

fn identity_of(handle: &OwnedHandle) -> std::io::Result<FileIdentity> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(handle.0, &mut info) }.map_err(std::io::Error::other)?;
    Ok(FileIdentity {
        volume_serial: info.dwVolumeSerialNumber,
        file_index: (u64::from(info.nFileIndexHigh) << HIGH_WORD_SHIFT)
            | u64::from(info.nFileIndexLow),
    })
}

pub(super) fn file_identity(path: &Path) -> std::io::Result<FileIdentity> {
    identity_of(&open_attributes(path)?)
}

/// `path` 所在卷的根（`C:\`、`\\?\C:\`、`\\server\share\`）。
fn volume_root(path: &Path) -> Option<PathBuf> {
    let root: PathBuf = path
        .components()
        .take_while(|component| matches!(component, Component::Prefix(_) | Component::RootDir))
        .collect();
    (!root.as_os_str().is_empty()).then_some(root)
}

/// 按文件身份找回目录现在的位置：打开原路径所在卷的根作提示句柄，核对卷序列号后 `OpenFileById`。
/// 卷已不在、文件号已不存在（目录被删）都返回 `None`。
pub(super) fn locate_by_identity(old_path: &Path, identity: FileIdentity) -> Option<PathBuf> {
    let root = open_attributes(&volume_root(old_path)?).ok()?;
    if identity_of(&root).ok()?.volume_serial != identity.volume_serial {
        return None;
    }
    let descriptor = FILE_ID_DESCRIPTOR {
        dwSize: u32::try_from(std::mem::size_of::<FILE_ID_DESCRIPTOR>()).ok()?,
        Type: FileIdType,
        Anonymous: FILE_ID_DESCRIPTOR_0 {
            FileId: i64::from_ne_bytes(identity.file_index.to_ne_bytes()),
        },
    };
    let handle = unsafe {
        OpenFileById(
            root.0,
            &descriptor,
            FILE_READ_ATTRIBUTES.0,
            share_all(),
            None,
            FILE_FLAG_BACKUP_SEMANTICS,
        )
    }
    .ok()
    .map(OwnedHandle)?;
    let mut buffer = vec![0_u16; MAX_PATH_UNITS];
    let flags = GETFINALPATHNAMEBYHANDLE_FLAGS(FILE_NAME_NORMALIZED.0 | VOLUME_NAME_DOS.0);
    let length = unsafe { GetFinalPathNameByHandleW(handle.0, &mut buffer, flags) };
    let length = usize::try_from(length).ok()?;
    if length == 0 || length >= buffer.len() {
        return None;
    }
    use std::os::windows::ffi::OsStringExt;
    Some(PathBuf::from(std::ffi::OsString::from_wide(
        &buffer[..length],
    )))
}

#[cfg(test)]
#[path = "windows_identity_tests.rs"]
mod tests;
