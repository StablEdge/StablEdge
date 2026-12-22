//! OS-enforced execution backend for Agent-controlled code.

pub(crate) mod network_proxy;
mod policy;
mod protected;
mod startup_dirs;

#[cfg(target_os = "macos")]
mod macos;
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

pub use policy::{
    LeaseUnavailable, NetworkPolicy, RuntimeKind, SandboxPolicy, SANDBOX_DEFAULT_CPU_PERCENT,
    SANDBOX_DEFAULT_MEMORY_BYTES, SANDBOX_MAX_OUTPUT_BYTES, SANDBOX_MAX_TIMEOUT_SECS,
};
use protected::ContainedProtected;
pub use protected::ProtectedRoots;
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
use std::time::Instant;

use crate::security::exec::OneshotOutput;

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

#[derive(Debug, thiserror::Error)]
pub enum SandboxError {
    #[error("{0}")]
    Policy(&'static str),
    /// 可写根等于或落在受保护目录里（应用数据 / 安装目录），见 [`ProtectedRoots`]；包住受保护目录
    /// 时由后端遮挡，只有还不会遮挡的平台后端才仍按此拒绝。
    #[error("SANDBOX_WORKSPACE_PROTECTED")]
    WorkspaceProtected,
    #[error("SANDBOX_UNAVAILABLE")]
    Unavailable,
    // 这三个变体只由 `windows_wfp`（Windows Filtering Platform 网络围栏）构造；
    // 非 Windows 沙箱后端不走 WFP 路径，但 `skill_script` 的错误映射仍需覆盖它们，
    // 故保留变体形态。
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_NETWORK_SETUP_REQUIRED")]
    NetworkSetupRequired,
    /// 联网助手服务在跑但协议版本过旧（新宿主 + 老助手），需要到设置里修复。
    #[error("SANDBOX_NETWORK_HELPER_OUTDATED")]
    NetworkHelperOutdated,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_WFP_SETUP_FAILED at {stage}: {os_code}")]
    WfpSetupFailed { stage: String, os_code: u32 },
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    #[error("SANDBOX_SETUP_FAILED")]
    Setup,
    #[error("SANDBOX_SPAWN_FAILED")]
    Spawn,
    #[error("SANDBOX_WAIT_FAILED")]
    Wait,
    #[error("SANDBOX_TIMEOUT")]
    Timeout,
    /// 遮挡结束后没能把受保护目录的继承恢复原样；残留标记已留，下次启动再恢复。
    #[error("SANDBOX_ACL_RESTORE_FAILED")]
    AclRestore,
    /// 启动前核验遮挡没通过（受保护目录或其子项上仍有本次 SID 的越权允许），脚本没启动。
    #[error("SANDBOX_MASK_INCOMPLETE")]
    MaskIncomplete,
    /// 工作区的持久授权还在后台铺（首次运行），`processed` 是已处理的对象数。
    #[error("SANDBOX_PREPARING")]
    Preparing { processed: u64 },
    /// 上次铺到一半中断了（取消、进程被杀、断电），这次运行正接着铺；`processed` 同上。单独成码，
    /// 免得用户和模型以为卡住了或重新从零开始。
    #[error("SANDBOX_PREPARE_RESUMING")]
    PrepareResuming { processed: u64 },
    /// 同一工作区正有联网方式不同的运行（一个联网、一个断网），稍后重试。
    #[error("SANDBOX_NETWORK_MODE_CONFLICT")]
    NetworkModeConflict,
}

#[derive(Debug, Default)]
pub struct SandboxExecutor;

impl SandboxExecutor {
    /// `protected` 由调用方构造：生产路径用 [`ProtectedRoots::detect`] 加宿主的豁免子树。
    pub async fn execute(
        &self,
        command: SandboxCommand,
        policy: SandboxPolicy,
        protected: &ProtectedRoots,
    ) -> Result<SandboxOutput, SandboxError> {
        let masked = policy.validate(protected)?;
        // 只有 Windows 后端会遮挡被包住的受保护目录；其他平台遇到包住仍按旧口径拒绝。
        if !masked.is_empty() && !cfg!(target_os = "windows") {
            return Err(SandboxError::WorkspaceProtected);
        }
        tracing::debug!(runtime = ?policy.runtime, "starting OS-sandboxed process");
        let started = Instant::now();
        let output = platform_execute(command, &policy, &masked).await?;
        Ok(SandboxOutput {
            stdout: output.stdout,
            stderr: output.stderr,
            exit_code: output.exit_code,
            truncated: output.truncated,
            duration_ms: started.elapsed().as_millis().min(u128::from(u64::MAX)) as u64,
        })
    }
}

#[cfg_attr(not(target_os = "windows"), allow(unused_variables))]
async fn platform_execute(
    command: SandboxCommand,
    policy: &SandboxPolicy,
    masked: &[ContainedProtected],
) -> Result<OneshotOutput, SandboxError> {
    #[cfg(target_os = "windows")]
    {
        return windows::execute_masked(command, policy, masked).await;
    }
    #[cfg(target_os = "macos")]
    {
        return macos::execute(command, policy).await;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (command, policy);
        Err(SandboxError::Unavailable)
    }
}
