//! 宿主锁的 Unix 实现：对整个锁文件加 `flock`（std 的 `File::try_lock` / `try_lock_shared`）。
//!
//! - std 打开文件默认带 `O_CLOEXEC`：拉起的子进程（sidecar、终端宿主）exec 之后不持有这个描述符，
//!   不会替本进程把锁一直拿着；
//! - `flock` 跟着打开的文件描述走，进程退出或描述符关闭时系统自动放锁，被强杀也不会留下「死锁」；
//!   同一进程里分别打开两次也互斥（单测靠这一点在进程内验证）；
//! - 劝告式锁，不挡读写：别的进程照样能读正文、能来探测。Windows 只锁远处一个字节是为了不挡正文，
//!   `flock` 本来就不挡，锁整个文件即可，[`super::HOST_LOCK_BYTE_OFFSET`] 在这里用不上。

use std::fs::{File, OpenOptions, TryLockError};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::HostLockInfo;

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
        if locked(file.try_lock())? {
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

    /// 覆盖写正文（先截断再写）。`flock` 不挡读写，读者随时读得到。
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
        // 失败也无妨：描述符随后关闭，系统照样放锁。
        let _ = self.file.unlock();
    }
}

/// 探测：有宿主拿着锁返回 `true`。用共享锁试一下、拿到立刻放掉，不影响任何一方。
pub fn probe_host_lock(path: &Path) -> io::Result<bool> {
    held_by_someone(&open(path)?)
}

/// 只探已有的锁文件（[`super::probe_shared`] 用）：不建目录、不建文件，只读打开；文件不在时
/// 返回 `NotFound`。有宿主拿着锁返回 `true`。
pub(super) fn probe_existing(path: &Path) -> io::Result<bool> {
    held_by_someone(&OpenOptions::new().read(true).open(path)?)
}

fn held_by_someone(file: &File) -> io::Result<bool> {
    if !locked(file.try_lock_shared())? {
        return Ok(true);
    }
    let _ = file.unlock();
    Ok(false)
}

fn open(path: &Path) -> io::Result<File> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

/// 不等待上锁的结果：拿到 `true`，被别人锁着 `false`，其余失败原样返回。
fn locked(result: Result<(), TryLockError>) -> io::Result<bool> {
    match result {
        Ok(()) => Ok(true),
        Err(TryLockError::WouldBlock) => Ok(false),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

#[cfg(test)]
#[path = "lock_unix_tests.rs"]
mod tests;
