//! 宿主锁的 macOS 实现（mac 分支，保护清单 §63）：对锁文件整文件加 `flock`
//! （std `File::try_lock` / `try_lock_shared`，在 macOS 上就是 `flock(LOCK_NB)`），对外接口与
//! `lock_windows.rs` 同名同义，上层（`host::lock`、`host::gui::lock_gate`、终端客户端探测）不分平台。
//!
//! - `flock` 是建议锁，只拦同样来拿锁的进程；读写正文不受影响，别的进程照样能读、能来探测；
//! - std 打开文件一律带 `O_CLOEXEC`，拉起的子进程（sidecar、终端宿主）exec 后不持有这个描述符，
//!   不会替本进程把锁一直拿着；
//! - 锁跟着打开的文件描述，进程退出（含被强杀）时内核自动放锁，不会留下「死锁」。
//!
//! 与 Windows 的差别：Windows 锁的是偏移 [`super::HOST_LOCK_BYTE_OFFSET`] 处的一个字节，这里锁整个
//! 文件；`flock` 不拦读写，正文照样可读写，语义相同。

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
        if held_by_other(file.try_lock())? {
            return Ok(None);
        }
        Ok(Some(Self {
            file,
            path: path.to_path_buf(),
        }))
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

    /// 覆盖写正文（先截断再写）。`flock` 不拦读写，读者不会被锁挡住。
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
        // 失败也无妨：描述符随后关闭，内核照样放锁。
        let _ = self.file.unlock();
    }
}

/// 探测：有宿主拿着锁返回 `true`。用共享锁试一下、拿到立刻放掉，不影响任何一方。
pub fn probe_host_lock(path: &Path) -> io::Result<bool> {
    probe_file(&open(path)?)
}

/// 只探已有的锁文件（[`super::probe_shared`] 用）：不建目录、不建文件，只读打开；文件不在时
/// 返回 `NotFound`。有宿主拿着锁返回 `true`。
pub(super) fn probe_existing(path: &Path) -> io::Result<bool> {
    probe_file(&OpenOptions::new().read(true).open(path)?)
}

fn probe_file(file: &File) -> io::Result<bool> {
    if held_by_other(file.try_lock_shared())? {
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

/// `try_lock*` 的结果：拿到 `Ok(false)`，被别人锁着 `Ok(true)`，其余错误原样返回。
fn held_by_other(result: Result<(), TryLockError>) -> io::Result<bool> {
    match result {
        Ok(()) => Ok(false),
        Err(TryLockError::WouldBlock) => Ok(true),
        Err(TryLockError::Error(error)) => Err(error),
    }
}

#[cfg(test)]
#[path = "lock_macos_tests.rs"]
mod tests;
