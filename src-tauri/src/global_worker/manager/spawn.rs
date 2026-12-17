use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use uuid::Uuid;

use crate::plugin::process::PluginStdout;
use crate::plugin_worker::types::WorkerExecutionPolicy;
use crate::process::host_job::{spawn_adopted, KIND_GLOBAL_WORKER};

use super::process::{StderrTail, WorkerController, WorkerProcess};

/// 在阻塞线程池上执行 [`spawn`]。
///
/// Windows 首次拉起某插件的沙箱 Worker 时要写 AppContainer ACL（阻塞式
/// `SetNamedSecurityInfoW` 系统调用），不允许占用 tokio 异步工作线程：
/// 慢 spawn 一旦占住 runtime 线程，宿主全部命令（对话、终止、插件操作）
/// 都会停摆（2026-08-03 宿主假死事故）。
#[allow(clippy::too_many_arguments)]
pub(super) async fn spawn_off_runtime(
    resource_dir: &Path,
    root: &Path,
    data_dir: Option<&Path>,
    runtime: &str,
    entrypoint: &str,
    policy: WorkerExecutionPolicy,
    sandbox_id: &str,
    memory_mb: u32,
    cpu_percent: u32,
) -> Result<WorkerProcess, String> {
    let resource_dir = resource_dir.to_path_buf();
    let root = root.to_path_buf();
    let data_dir = data_dir.map(Path::to_path_buf);
    let runtime = runtime.to_owned();
    let entrypoint = entrypoint.to_owned();
    let sandbox_id = sandbox_id.to_owned();
    tokio::task::spawn_blocking(move || {
        spawn(
            &resource_dir,
            &root,
            data_dir.as_deref(),
            &runtime,
            &entrypoint,
            policy,
            &sandbox_id,
            memory_mb,
            cpu_percent,
        )
    })
    .await
    .map_err(|error| format!("GLOBAL_WORKER_SPAWN_TASK_FAILED:{error}"))?
}

#[allow(clippy::too_many_arguments)]
fn spawn(
    resource_dir: &Path,
    root: &Path,
    data_dir: Option<&Path>,
    runtime: &str,
    entrypoint: &str,
    policy: WorkerExecutionPolicy,
    sandbox_id: &str,
    memory_mb: u32,
    cpu_percent: u32,
) -> Result<WorkerProcess, String> {
    let entrypoint = root.join(entrypoint);
    let (program, argument) = match runtime {
        "python" => (
            runtime_or_system(crate::runtime_bin::python_exe(resource_dir), "python"),
            Some(entrypoint.clone()),
        ),
        "node" => (
            runtime_or_system(crate::runtime_bin::node_exe(resource_dir), "node"),
            Some(entrypoint.clone()),
        ),
        "executable" => (entrypoint.clone(), None),
        _ => return Err("GLOBAL_WORKER_RUNTIME_UNSUPPORTED".to_owned()),
    };
    if crate::plugin_worker::policy::launches_in_os_sandbox(policy) {
        let handshake_token = Uuid::new_v4().to_string();
        let mut child = crate::plugin::process::spawn_worker(
            &entrypoint,
            if runtime == "executable" {
                None
            } else {
                Some(program.as_path())
            },
            sandbox_id,
            data_dir,
            &Uuid::new_v4().to_string(),
            &handshake_token,
            memory_mb,
            cpu_percent,
        )
        .map_err(|error| error.to_string())?;
        let stdin = child.stdin.take().ok_or("GLOBAL_WORKER_STDIN_MISSING")?;
        let stdout = child.stdout.take().ok_or("GLOBAL_WORKER_STDOUT_MISSING")?;
        let stderr_tail = StderrTail::default();
        if let Some(stderr) = child.stderr.take() {
            forward_stderr(stderr, stderr_tail.clone());
        }
        return Ok(WorkerProcess {
            controller: WorkerController::Sandbox(child),
            stdin,
            stdout: BufReader::new(stdout),
            initialized: false,
            declared_methods: HashSet::new(),
            handshake_token,
            stderr_tail,
            crash_recorded: false,
        });
    }
    let mut command = Command::new(program);
    if let Some(argument) = argument {
        command.arg(argument);
    }
    command
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::process::no_window::apply_tokio(&mut command);
    let mut child =
        spawn_adopted(&mut command, KIND_GLOBAL_WORKER).map_err(|error| error.to_string())?;
    let stderr_tail = StderrTail::default();
    if let Some(stderr) = child.stderr.take() {
        forward_stderr(Box::pin(stderr) as PluginStdout, stderr_tail.clone());
    }
    let stdin = child.stdin.take().ok_or("GLOBAL_WORKER_STDIN_MISSING")?;
    let stdout = child.stdout.take().ok_or("GLOBAL_WORKER_STDOUT_MISSING")?;
    Ok(WorkerProcess {
        controller: WorkerController::Plain(child),
        stdin: Box::pin(stdin),
        stdout: BufReader::new(Box::pin(stdout) as PluginStdout),
        initialized: false,
        declared_methods: HashSet::new(),
        handshake_token: Uuid::new_v4().to_string(),
        stderr_tail,
        crash_recorded: false,
    })
}

/// 把 Worker stderr 逐行转进宿主日志，同时留一份尾部给失败路径。
/// 只写日志的话插件作者根本看不到崩溃原因——宿主日志不在他们手里。
///
/// 不要自定义 `target:`——`observability` 的过滤器只放行 `agent_desktop=debug`，
/// 自造 target 会让这些行在 host.log 里凭空消失。
fn forward_stderr(stderr: PluginStdout, tail: StderrTail) {
    crate::runtime::spawn_background(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            // stderr 是插件原文，可能带凭据；host.log 只写脱敏版，尾部留原文供失败路径回传。
            tracing::warn!(
                worker_stderr = %crate::security::redaction::redact_sensitive(&line),
                "worker stderr"
            );
            tail.push(&line);
        }
    });
}

pub(crate) fn runtime_from_entrypoint(entrypoint: &str) -> Result<&'static str, String> {
    if entrypoint.ends_with(".py") {
        Ok("python")
    } else if entrypoint.ends_with(".js") || entrypoint.ends_with(".mjs") {
        Ok("node")
    } else if entrypoint.ends_with(".exe") || !entrypoint.contains('.') {
        Ok("executable")
    } else {
        Err("PLUGIN_WORKER_RUNTIME_UNSUPPORTED".to_owned())
    }
}

/// `runtime` 这个值（上面算出来的，或全局 Worker 清单里写的）是不是「入口本身就是可执行文件」。
/// Linux 上安装时补执行位按它判（`security/worker_exec.rs` 的两个调用方），判断只写在这一处。
#[cfg(target_os = "linux")]
pub(crate) fn is_executable_runtime(runtime: &str) -> bool {
    runtime == "executable"
}

fn runtime_or_system(bundled: PathBuf, fallback: &str) -> PathBuf {
    if bundled.exists() {
        return bundled;
    }
    if let Some(path) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&path) {
            for candidate in [
                directory.join(fallback),
                directory.join(format!("{fallback}.exe")),
            ] {
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
    }
    PathBuf::from(fallback)
}

#[cfg(all(test, target_os = "linux"))]
#[path = "spawn_linux_tests.rs"]
mod linux_tests;

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use tokio::io::AsyncWriteExt;

    use super::*;
    use crate::process::host_job::group_probe;

    const SHELL: &str = "/bin/sh";
    const ENTRYPOINT: &str = "worker";

    /// 不受限档的全局 Worker 要自立进程组。入口是指向 `sh` 的链接：不带参数的 `sh` 从 stdin
    /// 读命令，这样不用往磁盘上写可执行文件。
    #[tokio::test]
    async fn unrestricted_worker_runs_in_its_own_process_group() {
        let root = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(SHELL, root.path().join(ENTRYPOINT)).expect("symlink");
        let mut worker = spawn(
            root.path(),
            root.path(),
            None,
            "executable",
            ENTRYPOINT,
            WorkerExecutionPolicy::Unrestricted,
            "group-probe",
            0,
            0,
        )
        .expect("spawn");

        let command = format!("{}\n", group_probe::SCRIPT);
        worker
            .stdin
            .write_all(command.as_bytes())
            .await
            .expect("write");
        worker.stdin.flush().await.expect("flush");
        let mut line = String::new();
        worker.stdout.read_line(&mut line).await.expect("read");
        assert!(group_probe::output_shows_group_leader(&line));
    }
}
