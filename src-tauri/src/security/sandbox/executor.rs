//! 沙箱执行入口：校验策略，再交给本平台的后端。

use std::time::Instant;

use super::{
    ContainedProtected, ProtectedRoots, SandboxCommand, SandboxError, SandboxOutput, SandboxPolicy,
};
use crate::security::exec::OneshotOutput;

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

/// `masked` 是被可写根包住的受保护目录：会遮挡的后端拿去遮，还不会的有一个就拒绝。每个后端二选一。
async fn platform_execute(
    command: SandboxCommand,
    policy: &SandboxPolicy,
    masked: &[ContainedProtected],
) -> Result<OneshotOutput, SandboxError> {
    #[cfg(target_os = "windows")]
    {
        return super::windows::execute_masked(command, policy, masked).await;
    }
    #[cfg(target_os = "linux")]
    {
        return super::linux::execute(command, policy, masked).await;
    }
    #[cfg(target_os = "macos")]
    {
        if !masked.is_empty() {
            return Err(SandboxError::WorkspaceProtected);
        }
        return super::macos::execute(command, policy).await;
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (command, policy, masked);
        Err(SandboxError::Unavailable)
    }
}
