//! 启动时登记给 Skill 沙箱的目录（方案 C 第 1b 步）：经宿主路径接口（[`HostPaths`]）取，
//! 不再直接摸 tauri `AppHandle`，终端宿主接上自己的路径实现就能复用。
//!
//! 登记规则不变（去重、只认第一次、没登记按空名单），只多一条：登记完名单还是空的就记 warn——
//! 这些目录里有登录态，沙箱拦不住它们要让人看得见。
//!
//! Linux 上另登记框架自己用的几处目录（`linux_protected.rs`，同一份宿主路径），并在后台清一次上次留下的
//! 整组资源上限 slice（`linux_cgroup_sweep.rs`），不等它、不挡启动。

use std::path::PathBuf;

use super::protected::{app_identifier_dirs, register_app_identifier_dirs};
use crate::host::paths::HostPaths;

/// 启动时一步登记：经进程级宿主上下文取路径。顺序约束：必须在 `host::gui::attach_at_startup`
/// （装宿主上下文）之后调；上下文还没装时只记 warn、不登记。
pub fn register_startup_dirs_from_host() {
    #[cfg(target_os = "linux")]
    drop(crate::runtime::spawn_background(super::linux::sweep_system()));
    match crate::host::context() {
        Ok(host) => register_startup_dirs(host.paths()),
        Err(error) => tracing::warn!(%error, "sandbox identifier dirs not registered"),
    }
}

/// 从宿主路径取以应用标识命名的目录并登记。
pub fn register_startup_dirs(paths: &dyn HostPaths) {
    register_app_identifier_dirs(startup_dirs(paths));
    #[cfg(target_os = "linux")]
    super::register_framework_dirs(paths);
    if app_identifier_dirs().is_none_or(<[PathBuf]>::is_empty) {
        tracing::warn!(
            "sandbox app identifier dirs are not registered; skills are not denied them"
        );
    }
}

/// 以应用标识命名的五个目录（local_data / data / cache / config / log）是不是都取到了、并且都在
/// 已登记名单里。纯终端宿主登记后核对，缺一个就以 `HOST_EXIT_SANDBOX_UNREGISTERED`（77）退出；
/// 按「每一项都在名单里」比，不按名单条数比：名单去过重，Windows 上 cache 与 local_data 是同一个目录。
pub fn all_identifier_dirs_registered(paths: &dyn HostPaths) -> bool {
    let dirs = paths.identifier_dirs();
    let wanted = [
        dirs.local_data,
        dirs.data,
        dirs.cache,
        dirs.config,
        dirs.log,
    ];
    let registered = app_identifier_dirs().unwrap_or_default();
    wanted
        .iter()
        .all(|dir| dir.as_ref().is_some_and(|dir| registered.contains(dir)))
}

/// 要登记的目录（顺序同 [`crate::host::paths::IdentifierDirs::into_vec`]，缺项跳过）。
pub(crate) fn startup_dirs(paths: &dyn HostPaths) -> Vec<PathBuf> {
    paths.identifier_dirs().into_vec()
}

#[cfg(test)]
#[path = "startup_dirs_tests.rs"]
mod tests;
