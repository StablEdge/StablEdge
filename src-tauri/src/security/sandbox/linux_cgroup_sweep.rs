//! 应用启动时清一次上次留下的 slice（`linux_cgroup_slice.rs`）。
//!
//! 正常情况下每次调用结束都收了自己的 slice。留下的只有两种：宿主被强杀（来不及收），和应用退出时后台
//! 那一下没跑到。留下的 slice 里没有进程（宿主一没，沙箱里的进程跟着没），不占内存，只是用户管理器里多
//! 一个空单元和一个空的 cgroup 目录；用户注销时用户管理器会把它们带走，这里是不等注销先清掉。
//!
//! # 只清「建它的进程已经不在」的
//!
//! 名字里记着建它的进程号和那个进程的启动时刻。只有「这个进程号上现在没有进程，或者是另一个进程（启动
//! 时刻对不上）」的才清。本进程的、另一个正在跑的本应用实例的，都认得出来，不碰。名字不是这里起的
//! （`app.slice` 下面别的应用的 slice）一律不碰。
//!
//! 清就是 `systemctl --user stop`，和调用结束时收用的是同一个函数：万一里面还有进程，一起结束。没清掉的
//! 记一行日志，下次启动再试。够不着用户管理器、找不到它的 cgroup 目录时什么都不做（这种机器上本来也套
//! 不了整组上限，不会有留下的）。

use std::ffi::OsString;
use std::path::PathBuf;

use super::probe::{manager_cgroup, reachable_runtime_dir};
use super::slice::{GroupSlice, Owner, APP_SLICE, SYSTEMCTL_PATH};
use super::ENV_RUNTIME_DIR;

const CGROUP_ROOT: &str = "/sys/fs/cgroup";
const PROC_ROOT: &str = "/proc";

/// 清残留要看的东西。正式用 [`Self::system`]，测试里换成假的。
#[derive(Debug, Clone)]
pub(super) struct SweepInputs {
    pub systemctl: PathBuf,
    /// 宿主的 `XDG_RUNTIME_DIR`。
    pub runtime_dir: Option<OsString>,
    pub cgroup_root: PathBuf,
    pub proc_root: PathBuf,
}

impl SweepInputs {
    fn system() -> Self {
        Self {
            systemctl: PathBuf::from(SYSTEMCTL_PATH),
            runtime_dir: std::env::var_os(ENV_RUNTIME_DIR),
            cgroup_root: PathBuf::from(CGROUP_ROOT),
            proc_root: PathBuf::from(PROC_ROOT),
        }
    }
}

/// 清了一遍的结果。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct Swept {
    /// 清掉的。
    pub released: usize,
    /// 该清、没清掉的。
    pub failed: usize,
    /// 建它的进程还在，没碰的。
    pub kept: usize,
}

/// 应用启动时调一次。
pub(in crate::security::sandbox) async fn sweep_system() {
    let swept = sweep(&SweepInputs::system()).await;
    if swept.released + swept.failed > 0 {
        tracing::info!(
            released = swept.released,
            failed = swept.failed,
            kept = swept.kept,
            "启动时清了上次留下的整组上限 slice"
        );
    }
}

pub(super) async fn sweep(inputs: &SweepInputs) -> Swept {
    let mut swept = Swept::default();
    let Some(runtime_dir) = reachable_runtime_dir(inputs.runtime_dir.as_deref()) else {
        return swept;
    };
    let Some(manager) = manager_cgroup(&inputs.cgroup_root, &runtime_dir) else {
        return swept;
    };
    let Ok(entries) = std::fs::read_dir(manager.join(APP_SLICE)) else {
        return swept;
    };
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let Some(owner) = Owner::of_slice(&name) else {
            continue;
        };
        if owner.alive(&inputs.proc_root) {
            swept.kept += 1;
            continue;
        }
        let slice = GroupSlice::named(&inputs.systemctl, &runtime_dir, &manager, name);
        if slice.release_logged().await {
            swept.released += 1;
        } else {
            swept.failed += 1;
        }
    }
    swept
}

#[cfg(test)]
#[path = "linux_cgroup_sweep_tests.rs"]
mod tests;
