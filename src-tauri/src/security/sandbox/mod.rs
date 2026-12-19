//! OS-enforced execution backend for Agent-controlled code.

mod error;
mod executor;
pub(crate) mod network_proxy;
mod policy;
mod protected;
mod script_limits;
mod startup_dirs;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
mod linux_apparmor_check;
#[cfg(target_os = "linux")]
mod linux_args;
#[cfg(target_os = "linux")]
mod linux_ca_bundle;
#[cfg(all(test, target_os = "linux"))]
mod linux_e2e_support;
#[cfg(target_os = "linux")]
mod linux_mask;
#[cfg(target_os = "linux")]
mod linux_mask_links;
#[cfg(target_os = "linux")]
mod linux_os_release;
#[cfg(target_os = "linux")]
mod linux_probe;
#[cfg(target_os = "linux")]
mod linux_protected;
#[cfg(target_os = "linux")]
mod linux_resolv_conf;
#[cfg(target_os = "linux")]
mod linux_status;
#[cfg(all(test, target_os = "linux"))]
pub(crate) mod linux_test_support;
#[cfg(target_os = "linux")]
pub(crate) mod linux_unavailable_reason;
#[cfg(target_os = "linux")]
pub(crate) mod linux_worker;
#[cfg(target_os = "linux")]
mod linux_worker_roots;
#[cfg(target_os = "macos")]
mod macos;
pub(crate) mod status;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub(crate) mod windows_acl;
#[cfg(target_os = "windows")]
mod windows_acl_deny;
#[cfg(target_os = "windows")]
mod windows_acl_detach;
#[cfg(target_os = "windows")]
mod windows_acl_edit;
#[cfg(target_os = "windows")]
mod windows_acl_image;
#[cfg(target_os = "windows")]
mod windows_detach_journal;
#[cfg(target_os = "windows")]
mod windows_grant_ace;
#[cfg(target_os = "windows")]
mod windows_grant_cleanup;
#[cfg(target_os = "windows")]
mod windows_grant_job;
#[cfg(target_os = "windows")]
mod windows_grant_store;
#[cfg(target_os = "windows")]
mod windows_grant_walk;
#[cfg(target_os = "windows")]
mod windows_identity;
#[cfg(target_os = "windows")]
mod windows_launch;
#[cfg(target_os = "windows")]
mod windows_mask_verify;
#[cfg(target_os = "windows")]
mod windows_network;
#[cfg(target_os = "windows")]
mod windows_network_share;
#[cfg(target_os = "windows")]
mod windows_run_grants;
#[cfg(target_os = "windows")]
mod windows_wfp;

pub use error::SandboxError;
pub use executor::SandboxExecutor;
/// Linux：启动时调一次，登记框架自己用的几处目录，沙箱调用据此遮住它们。没登记时调用一律不执行。
#[cfg(target_os = "linux")]
pub(crate) use linux_protected::register_framework_dirs;
pub use policy::{
    LeaseUnavailable, NetworkPolicy, RuntimeKind, SandboxPolicy, SANDBOX_DEFAULT_CPU_PERCENT,
    SANDBOX_DEFAULT_MEMORY_BYTES, SANDBOX_MAX_OUTPUT_BYTES, SANDBOX_MAX_TIMEOUT_SECS,
};
use protected::ContainedProtected;
pub use protected::ProtectedRoots;
pub(crate) use script_limits::scripts_cannot_listen;
pub use startup_dirs::{all_identifier_dirs_registered, register_startup_dirs_from_host};

pub async fn configure_windows_network_service(action: &str) -> Result<(), SandboxError> {
    #[cfg(target_os = "windows")]
    {
        return windows_wfp::setup_service(action).await;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = action;
        Err(SandboxError::Unavailable)
    }
}

/// 启动时在后台线程恢复上次被强杀或恢复失败时留下的「受保护目录断开继承」（见
/// `windows_acl_detach`），再清持久授权的孤儿（工作区被删、移走、改名，见 `windows_grant_cleanup`）；
/// 不阻塞启动；非 Windows 平台为空操作。
pub fn spawn_detach_recovery() {
    #[cfg(target_os = "windows")]
    {
        let builder = std::thread::Builder::new().name("sandbox-detach-recover".into());
        let job = || {
            windows_acl_detach::recover_on_startup();
            let context = windows_acl_detach::DetachContext::production();
            let outcome = windows_grant_cleanup::cleanup_orphans(&context);
            if outcome.revoked + outcome.failed > 0 {
                tracing::info!(
                    revoked = outcome.revoked,
                    failed = outcome.failed,
                    "sandbox orphan grants processed at startup"
                );
            }
        };
        if builder.spawn(job).is_err() {
            tracing::warn!("failed to start sandbox detach recovery thread");
        }
    }
}

/// 移除工作区后在后台线程撤掉它的持久沙箱授权（正在铺的先取消），不阻塞调用方；
/// 非 Windows 平台为空操作。
pub fn spawn_workspace_grant_revoke(workspace: PathBuf) {
    #[cfg(target_os = "windows")]
    {
        let builder = std::thread::Builder::new().name("sandbox-grant-revoke".into());
        let job = move || {
            let context = windows_acl_detach::DetachContext::production();
            let outcome = windows_grant_cleanup::revoke_workspace(&context, &workspace);
            tracing::info!(
                revoked = outcome.revoked,
                failed = outcome.failed,
                "sandbox workspace grant revoked"
            );
        };
        if builder.spawn(job).is_err() {
            tracing::warn!("failed to start sandbox grant revoke thread");
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = workspace;
    }
}

/// 卸载程序 `--cleanup-sandbox-grants`：恢复残留的断开继承、撤掉 `data_root` 下登记的全部持久授权、
/// 删掉对应 profile。返回（撤掉数，失败数）；非 Windows 平台什么都不做。
pub fn cleanup_sandbox_grants(data_root: &std::path::Path) -> (usize, usize) {
    #[cfg(target_os = "windows")]
    {
        let context = windows_acl_detach::DetachContext::at_data_root(data_root);
        let outcome = windows_grant_cleanup::cleanup_all(&context);
        (outcome.revoked, outcome.failed)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = data_root;
        (0, 0)
    }
}

pub fn windows_network_service_installed() -> bool {
    #[cfg(target_os = "windows")]
    {
        windows_wfp::service_installed()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// 沙箱状态报告，给设置页和诊断用。只有 Linux 真的去查（每次都重新探测）；别的平台返回固定的
/// 「不适用」。报告不是开关，见 `status.rs`。
pub async fn status_query() -> status::SandboxStatus {
    #[cfg(target_os = "linux")]
    {
        linux_status::query().await
    }
    #[cfg(not(target_os = "linux"))]
    {
        status::SandboxStatus::not_applicable()
    }
}

/// Windows 联网助手服务的健康状态（设置页据此显示「已就绪 / 需要修复 / 版本过旧」）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub enum NetworkServiceHealth {
    Ready,
    /// 服务在跑，但协议版本和宿主不一致（升级后还是老助手），需要提权修复。
    Outdated,
    Unavailable,
}

pub async fn windows_network_service_health() -> NetworkServiceHealth {
    #[cfg(target_os = "windows")]
    {
        windows_wfp::service_health().await
    }
    #[cfg(not(target_os = "windows"))]
    {
        NetworkServiceHealth::Unavailable
    }
}

use std::ffi::OsString;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct SandboxCommand {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    pub env: Vec<(OsString, OsString)>,
}

#[derive(Debug)]
pub struct SandboxOutput {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub truncated: bool,
    pub duration_ms: u64,
}
