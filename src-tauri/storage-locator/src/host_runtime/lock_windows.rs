//! 宿主锁的 Windows 实现：`LockFileEx` 锁住锁文件偏移 [`HOST_LOCK_BYTE_OFFSET`] 处的一个字节。
//!
//! - 打开时共享读写（`FILE_SHARE_READ | FILE_SHARE_WRITE`），别的进程照样能读正文、能来探测；
//! - 句柄不可继承：std 打开的句柄默认就不可继承，这里再显式清一次继承标志，拉起的子进程
//!   （sidecar、终端宿主）不会替本进程把锁一直拿着；
//! - 进程退出或句柄关闭时系统自动放锁，被强杀也不会留下「死锁」。

use std::fs::{File, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::time::Duration;

use windows_sys::Win32::Foundation::{
    SetHandleInformation, ERROR_LOCK_VIOLATION, HANDLE, HANDLE_FLAG_INHERIT,
};
use windows_sys::Win32::Storage::FileSystem::{
    LockFileEx, UnlockFileEx, FILE_SHARE_READ, FILE_SHARE_WRITE, LOCKFILE_EXCLUSIVE_LOCK,
    LOCKFILE_FAIL_IMMEDIATELY,
};
use windows_sys::Win32::System::IO::OVERLAPPED;

use super::{HostLockInfo, HOST_LOCK_BYTE_LEN, HOST_LOCK_BYTE_OFFSET};

/// `LockFileEx` 不带 `LOCKFILE_EXCLUSIVE_LOCK` 就是共享锁。
const SHARED_LOCK: u32 = 0;

/// 拿住的宿主锁；丢弃即放锁。
#[derive(Debug)]
pub struct HostLock {
    file: File,
    path: PathBuf,
}

impl HostLock {
    /// 试一次：拿到返回 `Some`，别的进程拿着返回 `None`，其余失败返回错误。
    pub fn try_acquire(path: &Path) -> io::Result<Option<Self>> {
        let file = open(path)?;
        if lock(&file, LOCKFILE_EXCLUSIVE_LOCK)? {
            Ok(Some(Self {
                file,
                path: path.to_path_buf(),
            }))
        } else {
            Ok(None)
        }
    }

    /// 最多试 `attempts` 次（至少一次），两次之间等 `interval`。
    pub fn acquire(path: &Path, attempts: u32, interval: Duration) -> io::Result<Option<Self>> {
        for attempt in 0..attempts.max(1) {
            if attempt > 0 {
                std::thread::sleep(interval);
            }
            if let Some(lock) = Self::try_acquire(path)? {
                return Ok(Some(lock));
            }
        }
        Ok(None)
    }

    /// 覆盖写正文（先截断再写）。正文在锁区之前，读者不会被锁挡住。
    pub fn write_info(&mut self, info: &HostLockInfo) -> io::Result<()> {
        self.file.set_len(0)?;
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(info.render().as_bytes())?;
        self.file.flush()
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for HostLock {
    fn drop(&mut self) {
        // 失败也无妨：句柄随后关闭，系统照样放锁。
        unlock(&self.file);
    }
}

/// 探测：有宿主拿着锁返回 `true`。用共享锁试一下、拿到立刻放掉，不影响任何一方。
pub fn probe_host_lock(path: &Path) -> io::Result<bool> {
    let file = open(path)?;
    if !lock(&file, SHARED_LOCK)? {
        return Ok(true);
    }
    unlock(&file);
    Ok(false)
}

/// 只探已有的锁文件（[`super::probe_shared`] 用）：不建目录、不建文件，只读打开；文件不在时
/// 返回 `NotFound`。有宿主拿着锁返回 `true`。
pub(super) fn probe_existing(path: &Path) -> io::Result<bool> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(path)?;
    clear_inherit(&file)?;
    if !lock(&file, SHARED_LOCK)? {
        return Ok(true);
    }
    unlock(&file);
    Ok(false)
}

fn open(path: &Path) -> io::Result<File> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(path)?;
    clear_inherit(&file)?;
    Ok(file)
}

/// 显式清继承标志：拉起的子进程不替本进程拿着锁。
fn clear_inherit(file: &File) -> io::Result<()> {
    // SAFETY: 句柄来自调用方刚打开的 `file`，有效。
    if unsafe { SetHandleInformation(raw(file), HANDLE_FLAG_INHERIT, 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// 不等待地上锁（[`SHARED_LOCK`] 或 `LOCKFILE_EXCLUSIVE_LOCK`）。被别人锁着返回 `Ok(false)`。
fn lock(file: &File, mode: u32) -> io::Result<bool> {
    let mut overlapped = overlapped_at_lock_byte();
    // SAFETY: 句柄在 `file` 存活期间有效；`overlapped` 是本栈帧内的有效结构，同步句柄上调用即返回。
    let locked = unsafe {
        LockFileEx(
            raw(file),
            mode | LOCKFILE_FAIL_IMMEDIATELY,
            0,
            low(HOST_LOCK_BYTE_LEN),
            high(HOST_LOCK_BYTE_LEN),
            &mut overlapped,
        )
    };
    if locked != 0 {
        return Ok(true);
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
        Ok(false)
    } else {
        Err(error)
    }
}

fn unlock(file: &File) {
    let mut overlapped = overlapped_at_lock_byte();
    // SAFETY: 同 [`lock`]。
    unsafe {
        UnlockFileEx(
            raw(file),
            0,
            low(HOST_LOCK_BYTE_LEN),
            high(HOST_LOCK_BYTE_LEN),
            &mut overlapped,
        );
    }
}

fn overlapped_at_lock_byte() -> OVERLAPPED {
    // SAFETY: `OVERLAPPED` 是纯数据结构，全零是合法初值（与 C 端 `= {0}` 相同）。
    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    overlapped.Anonymous.Anonymous.Offset = low(HOST_LOCK_BYTE_OFFSET);
    overlapped.Anonymous.Anonymous.OffsetHigh = high(HOST_LOCK_BYTE_OFFSET);
    overlapped
}

fn raw(file: &File) -> HANDLE {
    file.as_raw_handle() as HANDLE
}

/// 64 位量的低 / 高 32 位（Win32 文件偏移与长度的拆法）。
fn low(value: u64) -> u32 {
    value as u32
}

fn high(value: u64) -> u32 {
    (value >> u32::BITS) as u32
}

#[cfg(test)]
#[path = "lock_windows_tests.rs"]
mod tests;
