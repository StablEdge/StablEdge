//! 后端实现二：系统浏览器 headless 进程 + CDP（默认后端）。Windows 上是 Edge，Linux 上是
//! Google Chrome（见 [`super::flavor`]）；类型名里的 Edge 是历史叫法。
//! - 一个 thread 一个 [`EdgeProcess`]（独立 profile 目录），进程内每个标签是一个
//!   CDP target，`tab_id` 即 CDP `targetId`；
//! - 求值走 `Runtime.evaluate(returnByValue, awaitPromise)`，结果序列化为 JSON
//!   字符串交给 [`super::super::dom::parse_envelope`]，与 WebView2 后端同构；
//! - click 优先派发真实鼠标事件（`Input.dispatchMouseEvent`），失败回退
//!   `el.click()`；type 用 `Input.insertText`；
//! - 空闲超过 [`IDLE_TIMEOUT`] 的进程由后台任务回收，下次 `open` 冷启动。

use super::super::backend::BackendResult;
use super::super::file_access::SharedFileJudge;
use super::super::AgentBrowserError;
use super::antibot::AntibotTracker;
use super::cdp::CdpClient;
use super::file_guard::FileGuard;
use super::process::{EdgeMode, EdgeProcess, LaunchedEdge};
use super::scripts::strip_headless_marker;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

/// 屏外窗口模式下握手成功后再等多久才去藏窗口：窗口创建可能略晚于管道就绪。
const HIDE_WINDOWS_DELAY: Duration = Duration::from_millis(300);
/// 关停会话时等 `Browser.close` 应答的上限，超时直接 kill。
const BROWSER_CLOSE_TIMEOUT: Duration = Duration::from_secs(3);
/// 无动作多久后回收进程。
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// 导航后等待 `Page.loadEventFired` 的上限；超时不算失败，只记日志。
pub(super) const NAVIGATE_TIMEOUT: Duration = Duration::from_secs(30);
/// 空闲回收巡检周期。
const REAPER_INTERVAL: Duration = Duration::from_secs(60);

/// 提供当前 profile 目录的闭包：登录态共享开关会改变目录（见阶段 3）。
pub type ProfileDirProvider = Arc<dyn Fn() -> PathBuf + Send + Sync>;

/// 同时存活的 Edge 实例上限。一个实例约 200–400MB，超额时按最久未用淘汰。
pub const MAX_LIVE_SESSIONS: usize = 5;

/// 从候选里挑出该被淘汰的那个：跳过常驻会话与即将启动的 `incoming` 自己，
/// 剩下的取 `last_used` 最早的。全被跳过时返回 `None`（调用方选择超额而不是硬杀）。
fn pick_lru_victim<'a>(candidates: &[(&'a str, bool, Instant)], incoming: &str) -> Option<&'a str> {
    candidates
        .iter()
        .filter(|(thread, keep_alive, _)| !keep_alive && *thread != incoming)
        .min_by_key(|(_, _, last_used)| *last_used)
        .map(|(thread, _, _)| *thread)
}

/// 一个标签（CDP target）。
#[derive(Debug, Clone)]
pub struct TabState {
    pub session_id: String,
}

/// 一个 thread 的 Edge 会话。
#[derive(Debug)]
pub struct EdgeSession {
    pub process: EdgeProcess,
    pub cdp: Arc<CdpClient>,
    pub tabs: HashMap<String, TabState>,
    pub user_agent: String,
    pub last_used: Instant,
    /// 常驻会话：豁免空闲回收与超额淘汰，只能由 `close` 或宿主退出收掉。
    /// 由 `browser` 工具的 `keep_alive` 置位——登录态贵、重建成本高的会话值得一直挂着。
    pub keep_alive: bool,
    /// 页面内 `file://` 请求守卫（见 [`super::file_guard`]）。
    pub file_guard: FileGuard,
}

pub(super) type SharedSession = Arc<Mutex<EdgeSession>>;

pub struct EdgeCdpBackend {
    pub(super) exe: super::exe_source::ExeSource,
    pub(super) profile_dir: ProfileDirProvider,
    pub(super) sessions: Mutex<HashMap<String, SharedSession>>,
    pub(super) idle_timeout: Duration,
    /// 反爬命中计数与「黏住」主机（跨 thread 共享）。
    pub(super) antibot: std::sync::Mutex<AntibotTracker>,
    /// thread → 独立 profile 目录（外部任务会话，见 [`super::isolation`]）。
    pub(super) profile_overrides: std::sync::Mutex<HashMap<String, PathBuf>>,
    /// 页面内 `file://` 请求的路径判定器（装配见 `startup::file_judge_for`：生产为 fs_guard，
    /// 拿不到 guard 时全部拒绝）。
    file_judge: SharedFileJudge,
}

impl std::fmt::Debug for EdgeCdpBackend {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EdgeCdpBackend")
            .field("exe", &self.exe)
            .field("profile_dir", &(self.profile_dir)())
            .field("idle_timeout", &self.idle_timeout)
            .finish_non_exhaustive()
    }
}

impl EdgeCdpBackend {
    /// 唯一构造入口：必须显式给判定器，每个会话都会拿它挂 [`FileGuard`]。
    /// 同时启动空闲回收任务（需在 tokio 运行时内调用；无运行时则不回收）。
    pub fn with_file_judge(
        exe: impl Into<super::exe_source::ExeSource>,
        profile_dir: ProfileDirProvider,
        file_judge: SharedFileJudge,
    ) -> Arc<Self> {
        let backend = Arc::new(Self {
            exe: exe.into(),
            profile_dir,
            sessions: Mutex::new(HashMap::new()),
            idle_timeout: IDLE_TIMEOUT,
            antibot: std::sync::Mutex::new(super::flavor::antibot_tracker()),
            profile_overrides: std::sync::Mutex::default(),
            file_judge,
        });
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let weak: Weak<Self> = Arc::downgrade(&backend);
            handle.spawn(async move {
                loop {
                    tokio::time::sleep(REAPER_INTERVAL).await;
                    let Some(strong) = weak.upgrade() else { break };
                    strong.reap_idle().await;
                }
            });
            // 上一轮残留无需启动时扫描：Job Object 与管道断开即退出已兜底（见 super::sweep）。
        }
        backend
    }

    /// 回收空闲会话。
    pub async fn reap_idle(&self) {
        let idle: Vec<(String, SharedSession)> = {
            let sessions = self.sessions.lock().await;
            let mut out = Vec::new();
            for (thread, session) in sessions.iter() {
                if let Ok(guard) = session.try_lock() {
                    if !guard.keep_alive && guard.last_used.elapsed() > self.idle_timeout {
                        out.push((thread.clone(), session.clone()));
                    }
                }
            }
            out
        };
        for (thread, _) in idle {
            tracing::info!(
                target: "stabledge::agent_browser",
                thread = %thread,
                "reaping idle agent browser"
            );
            self.shutdown_thread(&thread).await;
        }
    }

    /// 取或建某 thread 的会话。新建时按 `mode` 启动（黏住主机 → 真实窗口）。
    pub(super) async fn ensure_session(
        &self,
        thread_id: &str,
        mode: EdgeMode,
    ) -> BackendResult<SharedSession> {
        if let Some(existing) = self.sessions.lock().await.get(thread_id).cloned() {
            let alive = {
                let mut guard = existing.lock().await;
                guard.process.is_alive() && !guard.cdp.is_closed()
            };
            if alive {
                return Ok(existing);
            }
            self.shutdown_thread(thread_id).await;
        }
        self.start_session(thread_id, mode).await
    }

    /// 把某 thread 标记为常驻（或取消）。会话不存在时静默忽略：`open` 之后才有会话可标。
    pub(super) async fn mark_keep_alive(&self, thread_id: &str, keep_alive: bool) {
        let session = self.sessions.lock().await.get(thread_id).cloned();
        if let Some(session) = session {
            session.lock().await.keep_alive = keep_alive;
        }
    }

    /// 开新实例前先腾名额：按 `last_used` 从旧到新淘汰，跳过常驻会话与本 thread 自己。
    ///
    /// 放在启动**之前**而不是之后，是为了避免内存先冲到上限 +1 再回落。
    async fn enforce_session_cap(&self, incoming: &str) {
        loop {
            let victim = {
                let sessions = self.sessions.lock().await;
                if sessions.len() < MAX_LIVE_SESSIONS {
                    return;
                }
                let candidates: Vec<(&str, bool, Instant)> = sessions
                    .iter()
                    .filter_map(|(thread, session)| {
                        // 拿不到锁 = 正在被使用，不是「最久未用」的候选。
                        let guard = session.try_lock().ok()?;
                        Some((thread.as_str(), guard.keep_alive, guard.last_used))
                    })
                    .collect();
                pick_lru_victim(&candidates, incoming).map(str::to_string)
            };
            let Some(victim) = victim else {
                // 全是常驻或全在忙：宁可超额也不打断正在用的会话，留条日志便于排查内存。
                tracing::warn!(
                    target: "stabledge::agent_browser",
                    cap = MAX_LIVE_SESSIONS,
                    "no evictable agent browser session; exceeding the cap"
                );
                return;
            };
            tracing::info!(
                target: "stabledge::agent_browser",
                thread = %victim,
                cap = MAX_LIVE_SESSIONS,
                "evicting least-recently-used agent browser to stay under the session cap"
            );
            self.shutdown_thread(&victim).await;
        }
    }

    /// 以指定模式（重新）启动某 thread 的会话并登记。调用方负责先关停旧会话。
    pub(super) async fn start_session(
        &self,
        thread_id: &str,
        mode: EdgeMode,
    ) -> BackendResult<SharedSession> {
        self.enforce_session_cap(thread_id).await;
        let profile = self.profile_for(thread_id);
        let launched = self.launch_session(thread_id, &profile, mode).await?;
        let session = Arc::new(Mutex::new(launched));
        self.sessions
            .lock()
            .await
            .insert(thread_id.to_string(), session.clone());
        Ok(session)
    }

    /// 反爬簿记（同步锁，持有期间不 await）。
    pub(super) fn antibot(&self) -> std::sync::MutexGuard<'_, AntibotTracker> {
        self.antibot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// 拉起进程、完成管道握手（握手即 `Browser.getVersion`，顺带拿到 UA）并等 `file://` 守卫
    /// 就绪（含启动前已存在的 target）。就绪前会话不登记，宿主不会建标签、发导航；守卫不可用
    /// 就杀掉进程报错：不受拦截的浏览器不能交出去。
    pub(super) async fn launch_session(
        &self,
        thread_id: &str,
        profile: &std::path::Path,
        mode: EdgeMode,
    ) -> BackendResult<EdgeSession> {
        let LaunchedEdge {
            mut process,
            cdp,
            version,
        } = EdgeProcess::launch(&self.exe.resolve().await?, profile, mode).await?;
        let file_guard = match FileGuard::start(cdp.clone(), thread_id, self.file_judge()).await {
            Ok(guard) => guard,
            Err(error) => {
                process.kill().await;
                return Err(error);
            }
        };
        let user_agent = version
            .get("userAgent")
            .and_then(Value::as_str)
            .map(strip_headless_marker)
            .unwrap_or_default();
        if mode == EdgeMode::WindowedOffscreen {
            tokio::time::sleep(HIDE_WINDOWS_DELAY).await;
            let pid = process.pid;
            let n = super::process::hide_windows_of_pid(pid);
            tracing::debug!(
                target: "stabledge::agent_browser",
                pid,
                windows = n,
                "hid offscreen Edge windows"
            );
        }
        Ok(EdgeSession {
            process,
            cdp,
            tabs: HashMap::new(),
            user_agent,
            last_used: Instant::now(),
            keep_alive: false,
            file_guard,
        })
    }

    /// 关闭并移除某 thread 的会话（幂等）。
    pub(super) async fn shutdown_thread(&self, thread_id: &str) {
        self.antibot().forget_thread(thread_id);
        let removed = self.sessions.lock().await.remove(thread_id);
        if let Some(session) = removed {
            let mut guard = session.lock().await;
            let _ = tokio::time::timeout(
                BROWSER_CLOSE_TIMEOUT,
                guard.cdp.send("Browser.close", json!({}), None),
            )
            .await;
            guard.process.kill().await;
            drop(guard);
            self.discard_isolated(thread_id);
        }
    }

    /// 取某 thread 的会话（不存在则报无目标）。
    pub(super) async fn session_for(&self, thread_id: &str) -> BackendResult<SharedSession> {
        self.sessions
            .lock()
            .await
            .get(thread_id)
            .cloned()
            .ok_or_else(|| {
                AgentBrowserError::NoTarget(
                    "agent 浏览器尚未启动：请先调用 browser_open".to_string(),
                )
            })
    }

    /// 当前判定器（供会话启动时交给 `file://` 守卫）。
    pub(super) fn file_judge(&self) -> SharedFileJudge {
        self.file_judge.clone()
    }
}

#[cfg(test)]
#[path = "backend_tests.rs"]
mod tests;
