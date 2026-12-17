//! 导入前的磁盘剩余空间预检（方案 3.3：按解压后大小 × 11 / 10 预留）。
//! 只在 Windows 上查；其余平台返回 `None`，导入报告里加一条「未检查磁盘空间」的提醒。

use super::constants::{DISK_RESERVE_DENOMINATOR, DISK_RESERVE_NUMERATOR};
use super::error::{ThemeError, ThemeResult};
use std::path::Path;

/// 需要预留的字节数。
pub fn required_bytes(expanded: u64) -> u64 {
    expanded.saturating_mul(DISK_RESERVE_NUMERATOR) / DISK_RESERVE_DENOMINATOR
}

/// 查剩余空间是否够；`Ok(false)` 表示这个平台不查（调用方加提醒）。
pub fn ensure_space(dir: &Path, expanded: u64) -> ThemeResult<bool> {
    let Some(available) = free_space(dir) else {
        return Ok(false);
    };
    let required = required_bytes(expanded);
    if available < required {
        return Err(ThemeError::disk_space(required, available));
    }
    Ok(true)
}

/// `dir` 所在卷对当前用户可用的字节数；查不到返回 `None`。
#[cfg(windows)]
pub fn free_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    /// Win32 `BOOL` 的假值。
    const WIN32_FALSE: i32 = 0;

    let wide: Vec<u16> = dir
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut available: u64 = 0;
    // SAFETY: 路径以 NUL 结尾且在调用期间存活；后两个输出参数允许为空。
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (ok != WIN32_FALSE).then_some(available)
}

#[cfg(not(windows))]
pub fn free_space(_dir: &Path) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reserve_is_ten_percent_over_expanded_size() {
        assert_eq!(required_bytes(1000), 1100);
        assert_eq!(
            required_bytes(u64::MAX),
            u64::MAX / DISK_RESERVE_DENOMINATOR
        );
    }

    #[cfg(windows)]
    #[test]
    fn free_space_is_reported_for_the_temp_dir() {
        assert!(free_space(&std::env::temp_dir()).is_some());
        let error = ensure_space(&std::env::temp_dir(), u64::MAX / 2).unwrap_err();
        assert_eq!(error.code, super::super::codes::DISK_SPACE);
    }
}
