//! 悬停提示读不读这个文件。悬停跑在 explorer 的 UI 线程上，任何可能慢（网络、光驱）、
//! 会触发云下载（OneDrive 占位）或指向别处（符号链接、联接）的文件都不打开，只显示文件名。

use crate::constants::{
    DEVICE_PREFIX, DRIVE_CDROM, DRIVE_NO_ROOT_DIR, DRIVE_REMOTE, DRIVE_SEPARATOR, DRIVE_UNKNOWN,
    MAX_PACKAGE_BYTES, OPEN_FLAGS, PATH_SEPARATOR, SHARE_ALL, SKIP_ATTRIBUTES, UNC_PREFIX,
    UNC_PREFIX_FORWARD, VERBATIM_PREFIX, VERBATIM_UNC_PREFIX, WEBDAV_MARKERS,
};
use crate::wide::to_wide;
use std::fs::{File, OpenOptions};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use windows::Win32::Storage::FileSystem::{
    GetDriveTypeW, GetFileAttributesExW, GetFileExInfoStandard, WIN32_FILE_ATTRIBUTE_DATA,
};
use windows_core::PCWSTR;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    /// UNC、`\\?\UNC\`、设备路径、WebDAV。
    RemotePath,
    /// 网络盘、光驱、未知盘，或拿不到盘符。
    Drive,
    /// 重解析点、离线、云占位。
    Attributes,
    TooLarge,
    /// 属性或文件本身读不出来。
    Unreadable,
}

/// 纯字符串判断，不碰文件系统。
pub fn is_remote_path(path: &str) -> bool {
    let lower = path.to_lowercase();
    if lower.starts_with(VERBATIM_UNC_PREFIX) || lower.starts_with(DEVICE_PREFIX) {
        return true;
    }
    if WEBDAV_MARKERS.iter().any(|marker| lower.contains(marker)) {
        return true;
    }
    let unc = lower.starts_with(UNC_PREFIX) && !lower.starts_with(VERBATIM_PREFIX);
    unc || lower.starts_with(UNC_PREFIX_FORWARD)
}

/// 盘符根目录（`C:\`）。不是「盘符:」开头的路径（相对路径、卷 GUID 路径等）返回 `None`，按不读处理。
pub fn drive_root(path: &str) -> Option<String> {
    let rest = path.strip_prefix(VERBATIM_PREFIX).unwrap_or(path);
    let mut chars = rest.chars();
    let letter = chars.next().filter(char::is_ascii_alphabetic)?;
    (chars.next() == Some(DRIVE_SEPARATOR))
        .then(|| format!("{letter}{DRIVE_SEPARATOR}{PATH_SEPARATOR}"))
}

pub fn drive_readable(drive_type: u32) -> bool {
    !matches!(
        drive_type,
        DRIVE_UNKNOWN | DRIVE_NO_ROOT_DIR | DRIVE_REMOTE | DRIVE_CDROM
    )
}

pub fn attributes_readable(attributes: u32) -> bool {
    attributes & SKIP_ATTRIBUTES == 0
}

pub fn size_readable(size: u64) -> bool {
    size <= MAX_PACKAGE_BYTES
}

fn check_metadata(attributes: u32, size: u64) -> Result<(), Skip> {
    if !attributes_readable(attributes) {
        return Err(Skip::Attributes);
    }
    if !size_readable(size) {
        return Err(Skip::TooLarge);
    }
    Ok(())
}

fn drive_type(root: &str) -> u32 {
    let wide = to_wide(root);
    // SAFETY: `wide` 以 NUL 结尾并活到调用结束。
    unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) }
}

/// 不打开文件就拿属性和大小：对云占位文件不会触发下载。
fn attributes_and_size(path: &str) -> Option<(u32, u64)> {
    let wide = to_wide(path);
    let mut data = WIN32_FILE_ATTRIBUTE_DATA::default();
    // SAFETY: `wide` 以 NUL 结尾并活到调用结束；`data` 是本地变量，类型和 GetFileExInfoStandard 要求的一致。
    unsafe {
        GetFileAttributesExW(
            PCWSTR(wide.as_ptr()),
            GetFileExInfoStandard,
            (&mut data as *mut WIN32_FILE_ATTRIBUTE_DATA).cast(),
        )
    }
    .ok()?;
    let size = (u64::from(data.nFileSizeHigh) << u32::BITS) | u64::from(data.nFileSizeLow);
    Some((data.dwFileAttributes, size))
}

/// 依次过路径、盘符类型、属性和大小，再以三种共享方式打开；打开后按句柄再查一遍，
/// 防止检查和打开之间文件被换成链接或占位文件。
pub fn open_for_tip(path: &str) -> Result<File, Skip> {
    if is_remote_path(path) {
        return Err(Skip::RemotePath);
    }
    let root = drive_root(path).ok_or(Skip::Drive)?;
    if !drive_readable(drive_type(&root)) {
        return Err(Skip::Drive);
    }
    let (attributes, size) = attributes_and_size(path).ok_or(Skip::Unreadable)?;
    check_metadata(attributes, size)?;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(SHARE_ALL)
        .custom_flags(OPEN_FLAGS)
        .open(path)
        .map_err(|_| Skip::Unreadable)?;
    let metadata = file.metadata().map_err(|_| Skip::Unreadable)?;
    check_metadata(metadata.file_attributes(), metadata.file_size())?;
    Ok(file)
}
