//! 清掉以前的进程留下的调用目录和长驻 Worker 的临时目录（宿主被强杀时来不及删的）。
//!
//! 只动基目录的直接子项里名字符合 `call-<12 位十六进制>` 或 `worker-<12 位十六进制>` 的真实目录（符号链接
//! 不跟），别的一概不碰。两类目录一样对待，下面说「调用目录」的地方都包括 Worker 的。
//! 「是残留还是别的进程正在用」靠目录上的锁分（见 in_use.rs）：锁得上才删。任何一步锁不上，不管是
//! 有人拿着还是加锁本身出错，都不删。
//!
//! 整个过程拿着基目录的独占锁，别的进程这段时间建不了新的调用目录（它们建的时候要基目录的共享锁）。
//! 所以每个进程里脚本调用那一路只清一次（`CallTempHome::swept`），Worker 那一路也只清一次
//! （`WorkerTemp::create`），不能改成每次调用、每个 Worker 都清。

use super::in_use::DirLock;
use super::{is_temp_dir_name, remove_tree};
use std::path::Path;

/// 一轮清理各种结果的个数，只用来记日志。
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Swept {
    pub removed: usize,
    /// 别的进程（或本进程别的调用）正拿着锁。
    pub in_use: usize,
    /// 加锁出错，没法判断有没有人在用。
    pub lock_failed: usize,
    /// 锁上了但删不掉，留给以后某个进程。
    pub remove_failed: usize,
}

/// 日志只记个数和错误种类，不记路径。
pub(super) fn remove_unused(base: &Path) -> Swept {
    let mut swept = Swept::default();
    let _sweeping = match DirLock::exclusive(base) {
        Ok(lock) => lock,
        Err(error) => {
            tracing::warn!(
                kind = ?error.kind(),
                "sandbox temp sweep skipped: the base directory could not be locked"
            );
            return swept;
        }
    };
    let Ok(entries) = std::fs::read_dir(base) else {
        return swept;
    };
    for entry in entries.flatten() {
        if !entry.file_name().to_str().is_some_and(is_temp_dir_name) {
            continue;
        }
        // `DirEntry::file_type` 不跟符号链接。
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let path = entry.path();
        match DirLock::try_exclusive(&path) {
            Ok(Some(_unused)) => match remove_tree(&path) {
                Ok(()) => swept.removed += 1,
                Err(error) => {
                    swept.remove_failed += 1;
                    tracing::warn!(
                        kind = ?error.kind(),
                        "a stale sandbox temp directory could not be removed"
                    );
                }
            },
            Ok(None) => swept.in_use += 1,
            Err(error) => {
                swept.lock_failed += 1;
                tracing::warn!(
                    kind = ?error.kind(),
                    "a sandbox temp directory could not be locked; left in place"
                );
            }
        }
    }
    if swept != Swept::default() {
        tracing::info!(
            removed = swept.removed,
            in_use = swept.in_use,
            lock_failed = swept.lock_failed,
            remove_failed = swept.remove_failed,
            "swept sandbox temp directories"
        );
    }
    swept
}

#[cfg(test)]
mod tests;
