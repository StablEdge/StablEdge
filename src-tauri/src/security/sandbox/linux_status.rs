//! Linux 沙箱的状态报告：沙箱现在能不能用、不能用的原因、这个系统验没验证过，以及原因是
//! AppArmor 时该做哪一步。给设置页和诊断信息用，只读。返回体的类型在 `status.rs`（所有平台都编），
//! 入口是命令 `sandbox_status_query`。
//!
//! 每次查询都重新跑一遍启动器的 `probe`，不读也不改执行路径上记住的结论
//! （`linux_probe.rs` 的 `ProbeGate`）：用户按提示修好系统后回来看到的必须是当下的结果，
//! 而执行路径自己会在下次调用时重新探测。
//!
//! 整组资源上限那一段（`groupLimits`）不一样：同样每次重新探，但探完**会写回**执行路径记住的那一份
//! （`linux_cgroup_report.rs`）。那一份「给不出」的结论平时不会自己重探，靠这里恢复。它和沙箱可不可用
//! 无关：给不出时 `usable` 照样可以是 `true`。
//!
//! 这份报告不是开关。需要沙箱的功能能不能跑，只由执行路径决定；这里说「可用」而执行时
//! 探测没过，照样拒绝执行。

use std::path::Path;
use std::time::Duration;

use super::linux::{refresh_group_limits, LAUNCHER_PATH};
use super::linux_apparmor_check::{inspect, ProfilePaths};
use super::linux_os_release::detect;
use super::linux_probe::{log_safe_code, run_probe, PROBE_TIMEOUT};
use super::status::{GroupLimitsReport, SandboxStatus, SandboxSystemSupport};

/// 启动器文件不在（没装全，或者不是从我们的包装的）。宿主这一侧的原因码。
pub(super) const REASON_LAUNCHER_MISSING: &str = "LAUNCHER_MISSING";
/// 启动器 `probe` 的原因码（`src-tauri/sandbox-launcher/src/probe.rs` 的
/// `REASON_USERNS_APPARMOR`）：AppArmor 不让它建 user namespace。
const REASON_USERNS_APPARMOR: &str = "SBX_USERNS_APPARMOR";

/// 查一次当前状态。
pub(super) async fn query() -> SandboxStatus {
    let paths = ProfilePaths::system();
    let launcher = Path::new(LAUNCHER_PATH);
    let group_limits = refresh_group_limits().await;
    query_with(launcher, PROBE_TIMEOUT, &paths, detect(), group_limits).await
}

/// 启动器、时限、配置位置、系统判断、整组上限那一段都由参数给，测试里换成假的。
pub(super) async fn query_with(
    launcher: &Path,
    probe_timeout: Duration,
    profile_paths: &ProfilePaths,
    system: SandboxSystemSupport,
    group_limits: GroupLimitsReport,
) -> SandboxStatus {
    let outcome = if launcher.is_file() {
        run_probe(launcher, probe_timeout).await
    } else {
        Err(REASON_LAUNCHER_MISSING.to_owned())
    };
    let reason = outcome.err().map(|code| log_safe_code(&code).to_owned());
    let blocked_by_apparmor = reason.as_deref() == Some(REASON_USERNS_APPARMOR);
    let apparmor = blocked_by_apparmor.then(|| inspect(profile_paths));
    SandboxStatus {
        usable: reason.is_none(),
        reason,
        system,
        apparmor,
        group_limits: Some(group_limits),
    }
}

#[cfg(test)]
#[path = "linux_status_tests.rs"]
mod tests;
