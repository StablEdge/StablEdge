//! 启动 stdio 子进程并收进 kill-on-close Job（§8.2）。
//!
//! Windows 上以 `CREATE_SUSPENDED` 创建，收进 Job 之后再恢复线程：启动器式入口（venv 的
//! `python.exe`、`npx.cmd` 经 `cmd.exe`）在 assign 之前一行代码都跑不了，派生的孙进程必然
//! 继承 Job。rmcp 的 `TokioChildProcess` 只暴露 PID，所以按 PID 收编、按 PID 恢复。
//!
//! Linux 没有 Job：启动前让它自立进程组，启动后按 PID 登记给宿主的看门进程，宿主被强杀时由它按组结束
//! （[`crate::process::host_job`]）。macOS 上这两步是空操作。

use super::super::codes::{McpError, McpResult, LOCAL_MCP_START_FAILED};
use super::launch::{command, LaunchPlan};
use crate::security::secret_env::mask::Masker;
use rmcp::transport::TokioChildProcess;
use std::process::Stdio;
use tokio::process::ChildStderr;

pub struct Spawned {
    pub transport: TokioChildProcess,
    pub stderr: Option<ChildStderr>,
    #[cfg(windows)]
    pub job: Option<crate::process::windows_job::KillOnDropJob>,
}

fn start_failed(masker: &Masker, error: &std::io::Error) -> McpError {
    McpError::new(LOCAL_MCP_START_FAILED, masker.apply(&error.to_string()))
}

/// Job 建不出来或收编失败只记警告（与旧行为一致，进程仍能用，只是失去进程树兜底）；
/// 恢复失败则进程会永远挂着，必须报错——丢弃 `transport` 时 rmcp 与 `kill_on_drop` 会结束它。
#[cfg(windows)]
pub fn spawn(plan: &LaunchPlan, masker: &Masker) -> McpResult<Spawned> {
    use crate::process::{suspended, windows_job::KillOnDropJob};
    let mut cmd = command(plan);
    suspended::apply_tokio(&mut cmd);
    let (transport, stderr) = TokioChildProcess::builder(cmd)
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| start_failed(masker, &e))?;
    let pid = transport.id().ok_or_else(|| {
        McpError::new(LOCAL_MCP_START_FAILED, "server process exited before start")
    })?;
    let job = match KillOnDropJob::create(0).and_then(|job| job.assign_pid(pid).map(|()| job)) {
        Ok(job) => Some(job),
        Err(error) => {
            tracing::warn!(%error, "mcp server could not join kill-on-close job");
            None
        }
    };
    suspended::resume_process(pid).map_err(|e| start_failed(masker, &e))?;
    Ok(Spawned {
        transport,
        stderr,
        job,
    })
}

#[cfg(not(windows))]
pub fn spawn(plan: &LaunchPlan, masker: &Masker) -> McpResult<Spawned> {
    use crate::process::host_job::{lead_own_group, watch_pid, KIND_MCP_SERVER};
    let mut cmd = command(plan);
    lead_own_group(&mut cmd);
    let (transport, stderr) = TokioChildProcess::builder(cmd)
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| start_failed(masker, &e))?;
    watch_pid(transport.id(), KIND_MCP_SERVER);
    Ok(Spawned { transport, stderr })
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use super::*;
    use crate::process::host_job::group_probe;

    const SHELL: &str = "/bin/sh";
    const SHELL_RUN: &str = "-c";
    /// `exec` 让 shell 原地换成 sleep，不留下要另外收尾的孙进程。
    const LONG_RUNNING: &str = "exec sleep 30";

    fn long_running_plan() -> LaunchPlan {
        LaunchPlan {
            program: SHELL.into(),
            resolved: SHELL.into(),
            args: vec![SHELL_RUN.to_string(), LONG_RUNNING.to_string()],
            cmd_line: None,
            cwd: std::env::temp_dir(),
            env: Vec::new(),
            secrets: Vec::new(),
            warnings: Vec::new(),
        }
    }

    /// 看门进程是按进程组结束的：服务不自立进程组的话，它再起的进程（如 `npx` 起的 node）会留下来。
    #[tokio::test]
    async fn stdio_server_leads_its_own_process_group() {
        let spawned = spawn(&long_running_plan(), &Masker::default()).expect("spawn");
        let pid = spawned.transport.id().expect("pid");
        assert!(group_probe::pid_leads_group(pid));
    }
}
