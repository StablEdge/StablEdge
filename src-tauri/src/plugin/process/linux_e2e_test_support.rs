//! `linux_e2e_tests.rs` 和接着它的几个端到端测试文件共用的支撑：找真启动器，建包目录、数据目录、
//! 临时目录的基目录，起 Worker 并和它一行一行对话，等沙箱里的进程出现和消失。前提和怎么运行见
//! `linux_e2e_tests.rs` 文件头。

use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use tempfile::TempDir;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};

use crate::plugin::process::linux::test_support::dir_outside_tmp;
use crate::plugin::process::linux::{spawn_linux_via, ManifestLimits};
use crate::plugin::process::{PluginStdin, PluginStdout, SandboxedChild};
use crate::security::sandbox::linux_test_support::any_process_has;
use crate::security::sandbox::linux_worker::{self, WorkerCommand, WorkerRoots};

/// 和 `src-tauri/sandbox-launcher/tests/support/e2e.rs` 的 `E2E_BIN_ENV` 同名。
const E2E_BIN_ENV: &str = "STABLEDGE_SBX_E2E_BIN";
pub(in super::super) const SYSTEM_PYTHON: &str = "/usr/bin/python3";
pub(in super::super) const ENTRY_MODE: u32 = 0o755;
pub(super) const INSTANCE_ID: &str = "e2e-instance";
pub(super) const HANDSHAKE_TOKEN: &str = "e2e-token";
/// 清单里内存上限的默认档。
const MEMORY_MB: u32 = 256;
/// 清单里 CPU 百分比的一个合法值。这里的入口不套整组上限（`spawn_worker_in`），这个数到不了系统。
const CPU_PERCENT: u32 = 50;
/// 结束之后，沙箱里的进程最多再等这么久必须消失；启动之后等它出现也用这个时限。
pub(in super::super) const GONE_DEADLINE: Duration = Duration::from_secs(5);
pub(in super::super) const GONE_POLL: Duration = Duration::from_millis(50);
/// 等 Worker 回一行话的时限：等不到说明没起来或管道不通，不无限等。
const REPLY_TIMEOUT: Duration = Duration::from_secs(20);

fn real_launcher() -> PathBuf {
    let Some(value) = std::env::var_os(E2E_BIN_ENV).filter(|value| !value.is_empty()) else {
        panic!("需要环境变量 {E2E_BIN_ENV}：已被 AppArmor 放行的 stabledge-sandbox 的绝对路径");
    };
    let path = PathBuf::from(value);
    assert!(path.is_file(), "{E2E_BIN_ENV} 指向的文件不存在");
    path
}

/// 包目录、数据目录、Worker 临时目录的基目录，各是一个不在 `/tmp` 下面的临时目录。
pub(in super::super) struct Package {
    pub(super) package: TempDir,
    pub(super) data: TempDir,
    pub(super) temp_base: TempDir,
}

impl Package {
    pub(in super::super) fn new() -> Self {
        Self {
            package: dir_outside_tmp(),
            data: dir_outside_tmp(),
            temp_base: dir_outside_tmp(),
        }
    }

    /// 在包目录里写一个文件，返回它的路径。
    pub(in super::super) fn write(&self, name: &str, content: &str, mode: Option<u32>) -> PathBuf {
        let path = self.package.path().join(name);
        fs::write(&path, content).expect("write entry");
        if let Some(mode) = mode {
            fs::set_permissions(&path, fs::Permissions::from_mode(mode)).expect("chmod");
        }
        path
    }
}

/// 正在运行的 Worker 和它的两头管道。
pub(in super::super) struct Running {
    pub(in super::super) child: SandboxedChild,
    stdin: PluginStdin,
    stdout: Lines<BufReader<PluginStdout>>,
}

impl Running {
    pub(in super::super) async fn send(&mut self, line: &str) {
        self.stdin.write_all(line.as_bytes()).await.expect("write");
        self.stdin.write_all(b"\n").await.expect("write");
        self.stdin.flush().await.expect("flush");
    }

    pub(in super::super) async fn reply(&mut self) -> String {
        let next = tokio::time::timeout(REPLY_TIMEOUT, self.stdout.next_line());
        let line = next.await.expect("Worker 在时限内回话").expect("read");
        line.expect("Worker 没有关掉标准输出")
    }
}

/// 照正式调用方的样子，在 tokio 的阻塞线程上经真启动器启动。
pub(in super::super) async fn start(
    package: &Package,
    entrypoint: PathBuf,
    runtime: Option<&str>,
) -> Running {
    start_with_memory(package, entrypoint, runtime, MEMORY_MB).await
}

/// 同 `start`，清单里的内存值由调用方给。
pub(in super::super) async fn start_with_memory(
    package: &Package,
    entrypoint: PathBuf,
    runtime: Option<&str>,
    memory_mb: u32,
) -> Running {
    let launcher = real_launcher();
    let runtime = runtime.map(PathBuf::from);
    let data_dir = package.data.path().to_path_buf();
    let temp_base = package.temp_base.path().to_path_buf();
    let spawned: io::Result<SandboxedChild> = tokio::task::spawn_blocking(move || {
        spawn_linux_via(
            |roots: &WorkerRoots, command: WorkerCommand| {
                linux_worker::spawn_worker_in(&launcher, &temp_base, roots, command)
            },
            &entrypoint,
            runtime.as_deref(),
            Some(&data_dir),
            INSTANCE_ID,
            HANDSHAKE_TOKEN,
            ManifestLimits {
                memory_mb,
                cpu_percent: CPU_PERCENT,
            },
        )
    })
    .await
    .expect("spawn task");
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => panic!("Worker 没能经真启动器启动：{error}"),
    };
    let stdin = child.stdin.take().expect("stdin is a pipe");
    let stdout = child.stdout.take().expect("stdout is a pipe");
    Running {
        child,
        stdin,
        stdout: BufReader::new(stdout).lines(),
    }
}

/// 对照：先确认按这个标记认得出沙箱里的进程，后面「认不出了」才能当成「进程没了」。
/// 脚本先回话再 exec 成带标记的进程，所以要等一下。
pub(super) async fn wait_until_seen(marker: &str) {
    let deadline = Instant::now() + GONE_DEADLINE;
    while !any_process_has(marker) {
        assert!(Instant::now() < deadline, "在宿主上没看到沙箱里的进程");
        tokio::time::sleep(GONE_POLL).await;
    }
}

pub(super) async fn wait_until_gone(marker: &str) {
    let deadline = Instant::now() + GONE_DEADLINE;
    while any_process_has(marker) {
        assert!(Instant::now() < deadline, "结束之后沙箱里的进程还在");
        tokio::time::sleep(GONE_POLL).await;
    }
}
