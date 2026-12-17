//! 长驻 Worker（插件 Worker、策略不是「不受限」的全局 Worker）的临时目录，只在 Linux 上有。
//!
//! 沙箱里没有 `/tmp`，Worker 要一处能写临时文件的地方。给它的是 `<本机应用目录>/sandbox-tmp/` 下的一个
//! 目录，名字 `worker-<12 位十六进制>`，路径经 `TMPDIR` 告诉它（`security/sandbox/linux_worker.rs`）。
//! 和调用目录是同一套做法，代码也是同一份：
//!
//! - 0700，每个 Worker 进程一个，不和别的 Worker、别的调用共用。
//! - Worker 活着的时候宿主一直拿着目录上的锁；Worker 结束（这个值被丢弃）时删，删走 `remove_tree`。
//! - 宿主被强杀留下的，由以后的进程清残留时收走：认名字，锁得上才删（sweep.rs）。
//! - 本机应用目录在内存文件系统上、取不到、目录建不出来或锁不上时不给目录，Worker 也就不启动
//!   （不退回「没有临时目录照样启动」）。
//!
//! 目录下还有两个子目录由调用方建（`.dev-shm`、`home`，见 `security/sandbox/linux_worker.rs`）：路径经
//! `TMPDIR` 告诉 Worker，`HOME` 指到 `home` 那一个。已知限制：不限制 Worker 在里面占用的磁盘空间。

use std::path::Path;
use std::sync::Once;

use super::{create_private_dir, CallTemp, SkillScriptError, MOUNTINFO_PATH, WORKER_DIR_PREFIX};
use crate::storage::data_root;

/// 为什么没建成（只进日志）。
const REASON_NO_BASE: &str = "local_app_dir_unavailable";
const REASON_MEMORY_FS: &str = "base_on_memory_filesystem";
const REASON_SETUP: &str = "setup_failed";

/// 没能给 Worker 建临时目录。原因已经记进本机日志，这里不带。
#[derive(Debug)]
pub(crate) struct WorkerTempUnavailable;

/// 一个 Worker 的临时目录；丢弃时删除。
#[derive(Debug)]
pub(crate) struct WorkerTemp {
    dir: CallTemp,
    /// 测试里自带的基目录：排在 `dir` 后面，先删目录再删它。
    #[cfg(test)]
    _own_base: Option<tempfile::TempDir>,
}

impl WorkerTemp {
    /// 在正式位置建。有磁盘读写，在阻塞线程里调。
    ///
    /// 本进程第一次建的时候顺带清一次残留：只用插件、从不跑脚本的机器上，脚本调用那一路的清理
    /// 永远不会发生。所以一个进程里清理最多两次（脚本调用一次、这里一次），不是每个 Worker 一次。
    pub(crate) fn create() -> Result<Self, WorkerTempUnavailable> {
        static SWEPT: Once = Once::new();
        let base = data_root::sandbox_tmp_base();
        // 读不到挂载表就不查，和调用目录一样。
        let mounts = std::fs::read_to_string(MOUNTINFO_PATH).ok();
        Self::create_in(base.as_deref(), mounts.as_deref(), &SWEPT)
    }

    /// `base` 为 `None`：系统本机数据目录取不到。日志只记原因，不记路径。
    fn create_in(
        base: Option<&Path>,
        mounts: Option<&str>,
        swept: &Once,
    ) -> Result<Self, WorkerTempUnavailable> {
        let made = match base {
            None => Err(REASON_NO_BASE),
            Some(base) => {
                create_private_dir(base, mounts, swept, WORKER_DIR_PREFIX).map_err(reason_of)
            }
        };
        match made {
            Ok(dir) => Ok(Self {
                dir,
                #[cfg(test)]
                _own_base: None,
            }),
            Err(reason) => {
                tracing::warn!(reason, "no temp directory could be made for a worker");
                Err(WorkerTempUnavailable)
            }
        }
    }

    /// 测试用：建在给定的基目录里，不碰本机应用目录，不查挂载表。
    #[cfg(test)]
    pub(crate) fn in_base(base: &Path) -> Result<Self, WorkerTempUnavailable> {
        Self::create_in(Some(base), None, &Once::new())
    }

    /// 测试用：建在自带的基目录里（一个系统临时目录）。
    #[cfg(test)]
    pub(crate) fn in_own_base() -> Result<Self, WorkerTempUnavailable> {
        let own_base = tempfile::tempdir().expect("tempdir");
        let temp = Self::in_base(own_base.path())?;
        Ok(Self {
            dir: temp.dir,
            _own_base: Some(own_base),
        })
    }

    pub(crate) fn path(&self) -> &Path {
        self.dir.path()
    }

    /// 所在的基目录（已解析掉符号链接）。
    pub(crate) fn base(&self) -> &Path {
        let path = self.dir.path();
        path.parent().unwrap_or(path)
    }
}

/// 哪一步、什么错误种类，建目录的那一段已经记过；这里只分「在内存文件系统上」和其他。
fn reason_of(error: SkillScriptError) -> &'static str {
    match error {
        SkillScriptError::SandboxTempOnMemoryFs => REASON_MEMORY_FS,
        _ => REASON_SETUP,
    }
}

#[cfg(test)]
mod tests;
