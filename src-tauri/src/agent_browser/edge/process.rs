//! 单个浏览器子进程（Windows 上是 Edge，Linux 上是 Google Chrome 或 Chromium，见 `flavor.rs`；下文和类型名里的
//! Edge 是历史叫法）的生命周期：管道握手、Job Object 兜底回收、屏外真实窗口模式。启动参数在 `launch_args.rs`，
//! 起不来后怎么兜底在 `launch_plan.rs`，报错文案在 `codes.rs`（Linux 上在 `launch_failure.rs`）。
//! 一个对话（thread）一个进程；进程内多个 target（标签）由 [`super::cdp`] 管理。
//!
//! CDP 只走 `--remote-debugging-pipe`（见 [`super::launcher`] / [`super::pipe`]），**不开任何
//! TCP 调试端口**：CDP 没有认证，端口一开，本机任何进程都能连上来读写用户登录 Cookie、
//! 操控浏览器。管道句柄只有宿主和这个 Edge 进程持有。

use super::super::AgentBrowserError;
use super::cdp::CdpClient;
use super::child::EdgeChild;
use super::diagnosis::capture;
use super::flavor::{launch_env, BROWSER};
use super::launch_args::build_args;
use super::launch_failure::read_tail;
use super::launch_plan::{is_handoff_exit, launch_with_fallback};
use super::launch_plan::{pipe_closed_message, LaunchFailure};
use super::launcher::{spawn_with_pipes, SpawnedEdge};
use super::leftover::{JobLeftover, Leftover};
use super::pending_update::probe_install;
use super::pipe::PipeTransport;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// 拉起后等管道上第一条 `Browser.getVersion` 应答的上限。
const STARTUP_TIMEOUT: Duration = Duration::from_secs(10);
/// 握手失败后等进程交出退出码的宽限：管道先断、进程稍后才退出是常态。
const EXIT_CODE_GRACE: Duration = Duration::from_secs(2);
/// `kill` 等进程真正退出的上限。
const KILL_WAIT: Duration = Duration::from_secs(3);
/// Edge 自身输出的落盘位置（profile 目录内），启动失败时的唯一线索。
const STDERR_LOG: &str = "edge-stderr.log";
/// 换目录重试时给 profile 目录加的后缀。
const FALLBACK_SUFFIX: &str = ".retry";

/// 进程运行模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EdgeMode {
    /// `--headless=new`，无窗口。
    Headless,
    /// 真实窗口但摆在屏幕外（反爬回退路径）。
    WindowedOffscreen,
    /// 用户看得见的普通窗口（Linux 上的专用 Chrome，见 `shared_chrome.rs`）。
    Visible,
}

/// 一个受管的 Edge 进程。Drop 时终止整棵进程树。
pub struct EdgeProcess {
    pub mode: EdgeMode,
    pub profile_dir: PathBuf,
    pub pid: u32,
    child: EdgeChild,
    _job: Option<super::TreeGuard>,
}

impl std::fmt::Debug for EdgeProcess {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EdgeProcess")
            .field("mode", &self.mode)
            .field("profile_dir", &self.profile_dir)
            .field("pid", &self.pid)
            .finish_non_exhaustive()
    }
}

/// 启动成功的产物：进程、已握手的 CDP 连接、握手拿到的 `Browser.getVersion` 结果。
#[derive(Debug)]
pub struct LaunchedEdge {
    pub process: EdgeProcess,
    pub cdp: Arc<CdpClient>,
    pub version: Value,
}

impl EdgeProcess {
    /// 启动 Edge 并完成管道握手。失败后的兜底（更新挂起→新版本目录 exe，否则换干净 profile）见 [`super::launch_plan`]。
    pub async fn launch(
        exe: &Path,
        profile_dir: &Path,
        mode: EdgeMode,
    ) -> Result<LaunchedEdge, AgentBrowserError> {
        launch_with_fallback(
            exe,
            profile_dir,
            probe_install,
            move |exe: PathBuf, profile: PathBuf| async move {
                Self::launch_in(&exe, &profile, mode).await
            },
        )
        .await
    }

    /// 在指定 profile 目录里启动一个 Edge（不重试）；不能换目录的调用方（专用 Chrome）直接调这个。
    /// 就绪判据是管道上 `Browser.getVersion` 有应答。启动请求被移交给占着同一 profile 的实例时
    /// 进程退出、管道断开，那个实例不该也连不上，按「起不来」交给 [`Self::launch`] 兜底。
    pub(super) async fn launch_in(
        exe: &Path,
        profile_dir: &Path,
        mode: EdgeMode,
    ) -> Result<LaunchedEdge, LaunchFailure> {
        super::super::profile::ensure_private_dir(profile_dir).map_err(|e| {
            LaunchFailure::Other(format!("Create {BROWSER} profile dir failed: {e}"))
        })?;
        // stderr 用文件不用管道：headless Edge 平时就写 stderr，没人抽干的管道写满会堵死它。
        let stderr_log = profile_dir.join(STDERR_LOG);
        let stderr = std::fs::File::create(&stderr_log).ok();
        let args = build_args(profile_dir, mode);
        let env = launch_env(profile_dir);
        // Linux 上要说明登记给看门进程的类别；Windows 上进程直接进专属 Job，没有这个参数。
        #[cfg(target_os = "linux")]
        let spawned = spawn_with_pipes(exe, &args, stderr, super::launcher::watch_kind(mode), &env);
        #[cfg(not(target_os = "linux"))]
        let spawned = {
            debug_assert!(
                env.is_empty(),
                "Windows 的启动器不传环境变量，要给这种浏览器配就先让它支持"
            );
            spawn_with_pipes(exe, &args, stderr)
        };
        let SpawnedEdge {
            child,
            job,
            to_browser,
            from_browser,
        } = spawned.map_err(|e| {
            LaunchFailure::Other(format!("Spawn {BROWSER} failed ({}): {e}", exe.display()))
        })?;
        let cdp = Arc::new(CdpClient::new(PipeTransport::new(from_browser, to_browser)));
        close_cdp_on_exit(&child, &cdp);
        let started = Instant::now();
        let mut process = Self {
            mode,
            profile_dir: profile_dir.to_path_buf(),
            pid: child.pid(),
            child,
            _job: job,
        };

        let handshake = tokio::time::timeout(
            STARTUP_TIMEOUT,
            cdp.send("Browser.getVersion", json!({}), None),
        )
        .await;
        let error = match handshake {
            Ok(Ok(version)) => {
                tracing::info!(
                    target: "stabledge::agent_browser",
                    ?mode,
                    pid = process.pid,
                    elapsed_ms = started.elapsed().as_millis() as u64,
                    profile = %profile_dir.display(),
                    "Edge started for agent browser (CDP over pipe)"
                );
                return Ok(LaunchedEdge {
                    process,
                    cdp,
                    version,
                });
            }
            Ok(Err(error)) => error,
            Err(_) => {
                tracing::error!(
                    target: "stabledge::agent_browser",
                    ?mode,
                    profile = %profile_dir.display(),
                    stderr = %read_tail(&stderr_log),
                    "Edge is still running but never answered on the CDP pipe"
                );
                process.kill().await;
                return Err(LaunchFailure::Timeout(STARTUP_TIMEOUT.as_secs()));
            }
        };

        let exit_code = process.child.wait_exit(EXIT_CODE_GRACE).await;
        // 移交类失败：旧壳已退，它拉起的进程可能还在 Job 里，趁 Job 还没交出去拍现场。
        let snapshot = if is_handoff_exit(exit_code) {
            let active = process
                ._job
                .as_ref()
                .and_then(|j| j.active_processes().ok());
            capture(process.pid, active).await
        } else {
            None
        };
        // 管道断了进程却还活着：多半是它把 fd 3/4 关了，继续留着也没法控制它。
        process.kill().await;
        let stderr_tail = read_tail(&stderr_log);
        tracing::error!(
            target: "stabledge::agent_browser",
            %error,
            exit_code = ?exit_code,
            ?mode,
            exe = %exe.display(),
            profile = %profile_dir.display(),
            elapsed_ms = started.elapsed().as_millis() as u64,
            args = %args.join(" "),
            stderr = %stderr_tail,
            "Edge closed the CDP pipe during startup"
        );
        // Job 交给兜底逻辑：用原 profile 再启动前要先结束它、等它退完。
        let leftover = process
            ._job
            .take()
            .map(|job| Box::new(JobLeftover(job)) as Box<dyn Leftover>);
        Err(LaunchFailure::PipeClosed {
            exit_code,
            message: pipe_closed_message(exit_code, &stderr_tail),
            snapshot,
            leftover,
        })
    }

    /// 浏览器进程是否仍在运行。调用方（`ensure_session`）还会再 AND 上 `cdp.is_closed()`。
    pub fn is_alive(&mut self) -> bool {
        self.child.is_running()
    }

    #[cfg(test)] // 生产里由 close_cdp_on_exit 订阅；只有真 Edge 用例需要直接拿退出信号。
    pub fn exit_signal(&self) -> tokio::sync::watch::Receiver<bool> {
        self.child.exit_signal()
    }

    /// 在 `budget` 内等进程自己退出；到时还在返回 `false`。
    pub async fn exited_within(&self, budget: Duration) -> bool {
        self.child.wait_exit(budget).await.is_some()
    }

    /// 终止进程（幂等）。整棵树由 Job 在本结构体 drop 时收尾。
    pub async fn kill(&mut self) {
        self.child.kill(KILL_WAIT).await;
    }
    // 单测用的接管构造 `adopt_for_test`（仅 Linux）在 `process_tests.rs`。
}

/// 进程一退出就把 CDP 连接标记为断开，挂起命令立即失败，不必等管道 EOF。
fn close_cdp_on_exit(child: &EdgeChild, cdp: &Arc<CdpClient>) {
    let mut exited = child.exit_signal();
    let cdp = Arc::downgrade(cdp);
    tokio::spawn(async move {
        if exited.wait_for(|done| *done).await.is_ok() {
            if let Some(cdp) = cdp.upgrade() {
                cdp.mark_closed();
            }
        }
    });
}

/// 换目录重试用的兄弟目录。先清空再返回：重试的前提就是「这次一定是干净的」。
pub(super) fn fallback_profile_dir(profile_dir: &Path) -> PathBuf {
    let name = profile_dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "edge".to_string());
    let dir = profile_dir.with_file_name(format!("{name}{FALLBACK_SUFFIX}"));
    let _ = std::fs::remove_dir_all(&dir);
    dir
}

/// 把某进程的顶层窗口从任务栏 / Alt-Tab 里藏起来并保持不激活显示
/// （WindowedOffscreen 模式用；仅 Windows）。返回处理的窗口数。
#[cfg(windows)]
pub fn hide_windows_of_pid(pid: u32) -> usize {
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowLongPtrW, GetWindowThreadProcessId, SetWindowLongPtrW, ShowWindow,
        GWL_EXSTYLE, SW_SHOWNOACTIVATE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
    };

    struct Ctx {
        pid: u32,
        handled: usize,
    }

    unsafe extern "system" fn callback(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut Ctx);
        let mut owner_pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut owner_pid);
        if owner_pid == ctx.pid {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let next = (ex | WS_EX_TOOLWINDOW as isize) & !(WS_EX_APPWINDOW as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            ctx.handled += 1;
        }
        1
    }

    let mut ctx = Ctx { pid, handled: 0 };
    unsafe {
        EnumWindows(Some(callback), &mut ctx as *mut Ctx as LPARAM);
    }
    ctx.handled
}

#[cfg(not(windows))]
pub fn hide_windows_of_pid(_pid: u32) -> usize {
    0
}

#[cfg(test)]
#[path = "process_tests.rs"]
mod tests;
