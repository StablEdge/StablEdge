//! Linux 上 sidecar 和渠道连接器的解包目录，只在 Linux 上有。
//!
//! 这两个辅助进程是 PyInstaller 单文件包，每次启动都把自己解包到 `$TMPDIR/_MEI…`（不设时是 `/tmp`，
//! 一百多兆、几百个文件）。不少发行版定期清 `/tmp`，应用开着的时候解包出来的文件会被删掉。所以宿主
//! 每次启动它们之前在 `<本机应用目录>/unpack-tmp/` 下建一个目录，名字 `run-<12 位十六进制>`，经
//! `TMPDIR` 交给辅助进程（`sidecar/unpack_tmp.rs`）。
//!
//! 建、锁、清、删和调用目录、Worker 的临时目录是同一套（`create_private_dir`、in_use.rs、sweep.rs）：
//!
//! - 0700，每次启动一个，不和别的启动、别的宿主进程共用。
//! - 辅助进程活着的时候宿主一直拿着目录上的锁；它和它同组的进程都没了以后，宿主丢弃这个值，目录
//!   连同里面的 `_MEI…` 一起删。
//! - 宿主被强杀留下的，本进程启动时在后台清一次（[`sweep_leftovers`]），和第一次建目录共用一个
//!   `Once`，谁先到谁清：认名字，锁得上才删，符号链接不跟。
//!
//! 和那两类不同的地方：
//!
//! - 基目录另放（`unpack-tmp`，不在 `sandbox-tmp` 里），不进产品目录保护：内置 Skill 的文件就在解包
//!   目录里，模型要经文件工具读它们；放在 `/tmp` 时也不在产品目录保护里。沙箱里看不到它：执行层遮住
//!   的是整个本机应用目录（`sandbox/linux_protected.rs`）。它也在沙箱那份名单里：Linux 上
//!   `DataRoot::sandbox_protected_app_data_roots` 把整个本机应用目录挂在名单末尾，于是三平台共用的
//!   落点检查把工作区就是本机应用目录、或在它里面（包括在这个解包目录里面）的调用直接拒掉
//!   （`SANDBOX_WORKSPACE_PROTECTED`），所以脚本改不到解包出来的文件。
//! - 建不成时**不拦启动**：调用方不设 `TMPDIR`，辅助进程照旧解包到系统临时目录。
//! - 不查内存文件系统（`mounts` 传 `None`）：解包目录不进沙箱，落在 tmpfs 上也不比 `/tmp` 差；
//!   查的是 `noexec`，那样的挂载上解包出来的动态库加载不了，辅助进程会起不来。

use std::path::Path;
use std::sync::Once;

use super::{create_private_dir, mountinfo, prepare_base, sweep, CallTemp, UNPACK_DIR_PREFIX};
use crate::storage::data_root;

/// 为什么没建成（只进日志）。
const REASON_NO_BASE: &str = "local_app_dir_unavailable";
const REASON_SETUP: &str = "setup_failed";
const REASON_NOEXEC: &str = "base_on_noexec_mount";

/// 本进程清解包目录残留的那一次：启动时的后台清理和第一次建目录共用。
static SWEPT: Once = Once::new();

/// 没能建解包目录；`reason` 只进日志，不带路径。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct UnpackTempUnavailable {
    pub(crate) reason: &'static str,
}

/// 一次启动的解包目录；丢弃时连里面的东西一起删。
#[derive(Debug)]
pub(crate) struct UnpackTemp {
    dir: CallTemp,
}

impl UnpackTemp {
    /// 在正式位置建。有磁盘读写，在阻塞线程里调。
    pub(crate) fn create() -> Result<Self, UnpackTempUnavailable> {
        let base = data_root::unpack_tmp_base();
        // 读不到挂载表就不查 `noexec`：真不能执行时辅助进程起不来，和以前在 `/tmp` 上一样由启动失败暴露。
        let mounts = std::fs::read_to_string(super::MOUNTINFO_PATH).ok();
        Self::create_in(base.as_deref(), mounts.as_deref(), &SWEPT)
    }

    /// `base` 为 `None`：系统本机数据目录取不到。
    fn create_in(
        base: Option<&Path>,
        mounts: Option<&str>,
        swept: &Once,
    ) -> Result<Self, UnpackTempUnavailable> {
        let Some(base) = base else {
            return Err(unavailable(REASON_NO_BASE));
        };
        // 先解析出真实路径再查挂载：挂载表里是真实路径。
        let base = prepare_base(base).map_err(|error| {
            tracing::warn!(kind = ?error.kind(), "failed to prepare the unpack base directory");
            unavailable(REASON_SETUP)
        })?;
        if mounts.is_some_and(|content| mountinfo::is_noexec(content, &base)) {
            return Err(unavailable(REASON_NOEXEC));
        }
        create_private_dir(&base, None, swept, UNPACK_DIR_PREFIX)
            .map(|dir| Self { dir })
            .map_err(|_| unavailable(REASON_SETUP))
    }

    pub(crate) fn path(&self) -> &Path {
        self.dir.path()
    }
}

fn unavailable(reason: &'static str) -> UnpackTempUnavailable {
    UnpackTempUnavailable { reason }
}

/// 清以前的宿主进程留下的解包目录。有磁盘读写，调用方放到后台线程里。
pub(crate) fn sweep_leftovers() {
    if let Some(base) = data_root::unpack_tmp_base() {
        sweep_in(&base, &SWEPT);
    }
}

/// 基目录还没有（从没起过辅助进程）时不建它；基目录本身是符号链接时也不跟，留给第一次建目录时的那一次。
fn sweep_in(base: &Path, swept: &Once) {
    if !std::fs::symlink_metadata(base).is_ok_and(|meta| meta.is_dir()) {
        return;
    }
    swept.call_once(|| {
        sweep::remove_unused(base);
    });
}

#[cfg(test)]
mod tests;
