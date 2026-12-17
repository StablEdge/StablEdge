//! sidecar 进程管理器（P7-7 PR-G 拆分；0.4.7 管道第四笔改成私有管道）。
//!
//! [`SidecarManager`] 拥有 sidecar 子进程和当前代际的共享 holder。`start` 负责 spawn（命令见
//! [`super::command`]）并在 stdin / stdout 上握手（`hello` → `ready`，见 [`super::pipe::session`]），
//! 成功后这一代的 [`SidecarRpc`] 已装进 [`super::pipe::lifecycle`]，调用方经 [`super::client`] 发请求。
//! `stop` 走「`shutdown` 通知 → 等 `SHUTDOWN_EXIT_WAIT_SECS` → 强 kill 兜底」三段。
//!
//! 子进程由 [`ExitWatch`] 独占（11-23 B1）：自己退出也立刻清代际、PID；`Drop` 丢弃看守即杀子进程，
//! 避免主程序退出时 sidecar 残留。Windows 额外用 kill-on-close Job Object 纳管完整进程树。

use std::collections::VecDeque;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::RwLock;

use super::codes;
use super::command::{self, Launch};
use super::error::SidecarStartError;
use super::exit_watch::{CrashHook, ExitWatch, Holders};
use super::pipe::handlers::PipeHandlers;
use super::pipe::rpc::SidecarRpc;
use super::pipe::session::{self, SessionConfig};
use super::pipe::wire::PipeErr;
use super::stderr::{log_sidecar_stderr, push_stderr_sample, stderr_sample, StderrBuffer};

/// 发出 `shutdown` 通知后等子进程自己退出的上限，超时强杀。
const SHUTDOWN_EXIT_WAIT_SECS: u64 = 3;
const STOP_REASON: &str = "sidecar stopped by host";

/// 代际号：每次 spawn 加一，全进程单调，从 1 起（0 不用，免得和「没有」混）。
static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

pub struct SidecarManager {
    child: Option<ExitWatch>,
    rpc: Option<SidecarRpc>,
    #[cfg(target_os = "windows")]
    process_job: Option<crate::process::windows_job::KillOnDropJob>,
    generation: Arc<RwLock<Option<u64>>>,
    /// 与 Security Gateway 共享的 Sidecar 自身 PID holder（`0` = 未就绪 / 已退出）。
    ///
    /// spawn 成功后写入子进程 PID，`stop` / `Drop` 清零。供网关 `shell_execute`
    /// 自保护判定「命令是否会终止承载本次对话的 Sidecar」，避免写死 PID。
    sidecar_pid: Arc<AtomicU32>,
    /// 子进程意外退出时调（自动重启由上层装）。
    on_crash: Option<CrashHook>,
}

fn spawn_failed(message: String) -> SidecarStartError {
    SidecarStartError::new(codes::SPAWN_FAILED, message, true)
}

/// 握手失败映射成启动错误；管道协议码之外的（启动途中管道断了）算 `STARTUP_PIPE_CLOSED`。
fn handshake_error(err: PipeErr, stderr: &StderrBuffer) -> SidecarStartError {
    let code = [
        codes::HELLO_TIMEOUT,
        codes::READY_TIMEOUT,
        codes::PROTOCOL_MISMATCH,
    ]
    .into_iter()
    .find(|code| *code == err.code)
    .unwrap_or(codes::STARTUP_PIPE_CLOSED);
    let retryable = code != codes::PROTOCOL_MISMATCH;
    let message = format!("Sidecar handshake failed: {err}{}", stderr_sample(stderr));
    SidecarStartError::new(code, message, retryable)
}

fn host_handlers() -> Arc<PipeHandlers> {
    let mut handlers = PipeHandlers::default();
    super::upstream::relay::register(&mut handlers);
    Arc::new(handlers)
}

impl SidecarManager {
    pub fn new(generation_holder: Arc<RwLock<Option<u64>>>, sidecar_pid: Arc<AtomicU32>) -> Self {
        Self {
            child: None,
            rpc: None,
            #[cfg(target_os = "windows")]
            process_job: None,
            generation: generation_holder,
            sidecar_pid,
            on_crash: None,
        }
    }

    /// 装上意外退出回调；在 `start` 之前调用才对这一代生效。
    pub fn with_crash_hook(mut self, hook: CrashHook) -> Self {
        self.on_crash = Some(hook);
        self
    }

    /// spawn 并握手，返回这一代的代际号。
    pub async fn start(&mut self, launch: &Launch<'_>) -> Result<u64, SidecarStartError> {
        let mut cmd = command::build(launch)?;
        // 挂起创建：收进 Job 前子进程一行没跑，派生不出漏网孙进程（flags 同样不弹窗）。
        #[cfg(target_os = "windows")]
        crate::process::suspended::apply_tokio(&mut cmd);
        // T0：spawn 时刻。T0→sidecar 首条 STARTUP_PHASE 日志（sidecar.log）的 wall-clock 差即
        // "onefile 自解压 + 解释器初始化"耗时（见稳定性方案 ③）。
        let spawn_at = Instant::now();
        let mut child = cmd
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| spawn_failed(format!("Failed to spawn sidecar: {e}")))?;
        #[cfg(target_os = "windows")]
        let process_job =
            crate::process::windows_job::KillOnDropJob::attach(&child).map_err(|e| {
                let _ = child.start_kill();
                spawn_failed(format!("Failed to contain sidecar process tree: {e}"))
            })?;
        #[cfg(target_os = "windows")]
        (child
            .id()
            .ok_or_else(|| std::io::Error::other("sidecar exited before resume")))
        .and_then(crate::process::suspended::resume_process)
        .map_err(|e| {
            let _ = child.start_kill(); // 恢复不了就一直挂着：杀掉按启动失败处理
            spawn_failed(format!("Failed to resume suspended sidecar: {e}"))
        })?;
        tracing::info!(code = codes::STARTUP_SPAWN, "Sidecar process spawned");

        // 立即把子进程 PID 下发给共享 holder，供 Security Gateway 在握手完成之前就能拦截
        // 「杀自身 PID」的命令。
        if let Some(pid) = child.id() {
            self.sidecar_pid.store(pid, Ordering::Relaxed);
        }

        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.start_kill();
            return Err(SidecarStartError::new(
                codes::STDOUT_CAPTURE_FAILED,
                "Failed to capture sidecar stdio",
                true,
            ));
        };

        let stderr_sample_lines: StderrBuffer = Arc::new(Mutex::new(VecDeque::new()));
        if let Some(stderr) = child.stderr.take() {
            let mut err_reader = BufReader::new(stderr).lines();
            let stderr_sample_lines = stderr_sample_lines.clone();
            tokio::spawn(async move {
                let mut previous_was_warning = false;
                while let Ok(Some(line)) = err_reader.next_line().await {
                    push_stderr_sample(&stderr_sample_lines, line.clone());
                    previous_was_warning = log_sidecar_stderr(&line, previous_was_warning);
                }
            });
        }

        let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
        let holders = Holders {
            generation: self.generation.clone(),
            pid: self.sidecar_pid.clone(),
            on_crash: self.on_crash.clone(),
        };
        // 看守先接管子进程：握手途中退出也能清 PID；握手失败时杀掉它。
        let watch = ExitWatch::spawn(child, generation, holders);
        let mut config = SessionConfig::new(generation, host_handlers());
        config.on_hung = Some(watch.hung_hook());
        let opened = match session::open(stdout, stdin, config).await {
            Ok(opened) => opened,
            Err(err) => {
                watch.kill().await;
                return Err(handshake_error(err, &stderr_sample_lines));
            }
        };
        tracing::info!(
            code = codes::STARTUP_READY,
            generation,
            pid = opened.hello.pid,
            sidecar_version = %opened.hello.sidecar_version,
            "Sidecar ready over pipe (spawn->ready {} ms)",
            spawn_at.elapsed().as_millis()
        );

        *self.generation.write().await = Some(generation);
        self.child = Some(watch);
        self.rpc = Some(opened.rpc);
        #[cfg(target_os = "windows")]
        {
            self.process_job = Some(process_job);
        }
        Ok(generation)
    }

    pub async fn stop(&mut self) {
        let rpc = self.rpc.take();
        if let Some(mut child) = self.child.take() {
            child.expect_exit();
            // Sidecar 即将停止：先清零共享 PID holder，避免网关在 graceful
            // shutdown 窗口里仍把旧 PID 当成「活的 Sidecar」。
            self.sidecar_pid.store(0, Ordering::Relaxed);
            tracing::info!("Stopping sidecar...");
            if let Some(rpc) = &rpc {
                rpc.request_shutdown();
            }
            // 看守在子进程退出时已清代际、PID；会话看护随管道 EOF 撤下这一代的句柄。
            if !child
                .wait_exit(Duration::from_secs(SHUTDOWN_EXIT_WAIT_SECS))
                .await
            {
                tracing::warn!("Sidecar did not exit after shutdown note, forcing kill");
                child.kill().await;
            }
            *self.generation.write().await = None;
        }
        if let Some(rpc) = rpc {
            rpc.shutdown(STOP_REASON);
        }
        #[cfg(target_os = "windows")]
        {
            self.process_job.take();
        }
    }

    pub fn is_running(&self) -> bool {
        self.child.is_some()
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        // 无条件清零共享 PID holder：manager 析构即代表本实例不再担保任何
        // 活动 Sidecar。代码现状保证 spawn 写入新 PID 总发生在旧 manager 析构
        // 之后（restart 先 take+stop+drop 旧实例，再 new+start 新实例），不会
        // 把刚写入的新 PID 误清零。
        self.sidecar_pid.store(0, Ordering::Relaxed);
        if let Some(rpc) = self.rpc.take() {
            rpc.shutdown(STOP_REASON);
        }
        // 丢弃看守：它的任务杀子进程并清理；运行时已关时 kill_on_drop 兜底。
        drop(self.child.take());
        #[cfg(target_os = "windows")]
        {
            self.process_job.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_does_not_touch_shared_pid_holder() {
        // `new` 不应改写 holder——PID 生命周期只由 spawn 成功 / stop / Drop 驱动。
        let generation = Arc::new(RwLock::new(None));
        let pid = Arc::new(AtomicU32::new(7777));
        let _mgr = SidecarManager::new(generation, pid.clone());
        assert_eq!(pid.load(Ordering::Relaxed), 7777);
    }

    #[test]
    fn drop_clears_shared_pid_holder() {
        // 模拟 spawn 已写入 PID，manager 析构后 holder 必须回零，网关据此
        // 不会再把已退出的 Sidecar PID 当成保护目标。
        let generation = Arc::new(RwLock::new(None));
        let pid = Arc::new(AtomicU32::new(0));
        {
            let _mgr = SidecarManager::new(generation, pid.clone());
            pid.store(4242, Ordering::Relaxed);
        }
        assert_eq!(pid.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn handshake_errors_keep_protocol_codes_and_retry_rules() {
        let stderr: StderrBuffer = Arc::new(Mutex::new(VecDeque::new()));
        let cases = [
            (codes::HELLO_TIMEOUT, codes::HELLO_TIMEOUT, true),
            (codes::READY_TIMEOUT, codes::READY_TIMEOUT, true),
            (codes::PROTOCOL_MISMATCH, codes::PROTOCOL_MISMATCH, false),
            (
                crate::ipc::sidecar_pipe_codes::PEER_GONE,
                codes::STARTUP_PIPE_CLOSED,
                true,
            ),
        ];
        for (pipe_code, expected, retry) in cases {
            let err = handshake_error(PipeErr::new(pipe_code, "x"), &stderr);
            assert_eq!(err.code, expected);
            assert_eq!(err.should_retry_start(), retry, "{pipe_code}");
        }
    }

    #[test]
    fn generations_are_unique_and_nonzero() {
        let a = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
        let b = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
        assert!(a > 0 && b > a);
    }
}
