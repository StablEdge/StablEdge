//! 长驻 Worker 的测试入口，从 `linux_worker.rs` 原样搬出来的。别的模块的测试经
//! `linux_worker::spawn_worker_via` 这些名字用（那边重新导出了）。

use std::path::Path;

use super::super::linux::{no_groups, LAUNCHER_PATH};
use super::super::linux_probe::ProbeGate;
use super::super::linux_worker_roots::protected_user_dirs;
use super::super::SandboxError;
use super::{spawn_worker_with, SandboxedWorker, WorkerCommand, WorkerRoots};
use crate::security::skill_script::WorkerTemp;

/// 测试入口：启动器由参数给，探测结论每次新建，临时目录建在自带的基目录里（不碰本机应用目录）。
/// 不套整组上限（不去碰本机真的 `systemd-run`），下面那个入口也一样。
pub(crate) fn spawn_worker_via(
    launcher: &Path,
    roots: &WorkerRoots,
    command: WorkerCommand,
) -> Result<SandboxedWorker, SandboxError> {
    spawn_worker_with(
        launcher,
        &ProbeGate::new(),
        &no_groups(),
        &protected_user_dirs(),
        WorkerTemp::in_own_base,
        roots,
        command,
    )
}

/// 测试入口：同上，只是临时目录建在调用方给的基目录里（配真启动器的用例要它不在 `/tmp` 下面）。
pub(crate) fn spawn_worker_in(
    launcher: &Path,
    temp_base: &Path,
    roots: &WorkerRoots,
    command: WorkerCommand,
) -> Result<SandboxedWorker, SandboxError> {
    spawn_worker_with(
        launcher,
        &ProbeGate::new(),
        &no_groups(),
        &protected_user_dirs(),
        || WorkerTemp::in_base(temp_base),
        roots,
        command,
    )
}

/// 这台机器上装没装包里的启动器。走正式入口的测试据此分情况：没装时才能断言「拒绝」。
pub(crate) fn packaged_launcher_present() -> bool {
    Path::new(LAUNCHER_PATH).exists()
}
