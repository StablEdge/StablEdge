//! 专用 Chrome：Linux 上用户看得见的那个浏览器窗口，全应用只有一个。
//!
//! 和后台浏览器（[`super::backend`]，一个对话一个无头进程、最多 5 个、10 分钟不用回收）是两套
//! 规则，所以单独放：
//!
//! - 没开着就启动，开着就复用。启动期间拿着锁，同时来的第二个请求等它，不会起出第二个进程。
//! - 资料目录固定一个，用户在这个窗口里登录过的网站一直留着。所以启动只在这个目录里试一次，
//!   **不**像后台浏览器那样换一个兄弟目录重试：换了目录登录就全没了。目录被别的 Chrome 占着时
//!   报 [`CODE_PROFILE_BUSY`]，请用户先关掉占着它的那个窗口。
//! - 用户把窗口关了：进程退出、连接断开（[`super::process`] 里进程一退出就把连接标成断开），
//!   这里下次用到时发现它没了，就重新启动。登录还在，之前开着的页面不会回来。
//! - 退出登录、切换账号、重置数据时 `agent_browser::shutdown_all` 调 [`SharedChrome::shutdown`]：
//!   先请它自己关（让它把登录写回磁盘），等不到再结束进程。应用退出走限时的
//!   [`SharedChrome::shutdown_within`]。应用重启后不接回上一次的窗口。
//! - 设置里「清除浏览数据」清的是这个资料目录，做法在 [`super::shared_chrome_clear`]。
//!
//! 和后台浏览器一样只走 `--remote-debugging-pipe`，不开调试端口。Linux 上登记给看门进程时用单独的
//! 类别（`launcher_linux.rs` 的 `watch_kind`）。这个文件两种平台都编译，只在 Linux 上接线。

use super::super::backend::BackendResult;
use super::super::cookies::notes::tagged;
use super::super::AgentBrowserError;
use super::backend::ProfileDirProvider;
use super::cdp::CdpClient;
use super::exe_source::ExeSource;
use super::launch_plan::LaunchFailure;
use super::process::{EdgeMode, EdgeProcess, LaunchedEdge};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use tokio::time::{timeout_at, Instant};

/// 资料目录正被另一个 Chrome 占着，专用 Chrome 起不来。工具错误，message 以 `[CODE]` 开头。
pub const CODE_PROFILE_BUSY: &str = "AGENT_BROWSER_CHROME_PROFILE_BUSY";
pub const NOTE_PROFILE_BUSY: &str =
    "本应用专用的 Chrome 窗口没能打开：它的资料目录正被另一个 Chrome 占着，多半是本应用上一次打开的那个 Chrome 窗口还没关（不是用户平时自己用的 Chrome）。请告诉用户把那个窗口的所有标签都关掉后再试；桌面上找不到这样的窗口时，注销后重新登录系统再试。请不要原样重试";

/// 等 `Browser.close` 应答的上限。
const CLOSE_TIMEOUT: Duration = Duration::from_secs(3);
/// 应答之后等它自己退出的上限：它要把登录写回磁盘。到时还在才结束进程。
const EXIT_WAIT: Duration = Duration::from_secs(5);
/// 启动时自带的那张页面的地址（见 `launch_args.rs`）。
const BLANK_URL: &str = "about:blank";
const PAGE_TARGET: &str = "page";

/// 开着的那一个。
pub(super) struct Running {
    pub(super) process: EdgeProcess,
    pub(super) cdp: Arc<CdpClient>,
    /// 启动时自带的空白页。第一张真正的标签开出来后关掉它，之后为 `None`。
    pub(super) blank_target: Option<String>,
}

impl Running {
    /// 进程还在、连接也没断。用户关掉窗口后两样都不成立。
    pub(super) fn usable(&mut self) -> bool {
        self.process.is_alive() && !self.cdp.is_closed()
    }

    /// 先请它自己关（它要把登录写回磁盘），等不到再结束进程。
    pub(super) async fn close(mut self) {
        let close = self.cdp.send("Browser.close", json!({}), None);
        let _ = tokio::time::timeout(CLOSE_TIMEOUT, close).await;
        if !self.process.exited_within(EXIT_WAIT).await {
            tracing::warn!(
                target: "stabledge::agent_browser",
                pid = self.process.pid,
                "shared chrome did not exit after Browser.close; killing it"
            );
        }
        self.process.kill().await;
    }
}

pub struct SharedChrome {
    exe: ExeSource,
    pub(super) profile_dir: ProfileDirProvider,
    pub(super) running: Mutex<Option<Running>>,
}

impl std::fmt::Debug for SharedChrome {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SharedChrome")
            .field("exe", &self.exe)
            .finish_non_exhaustive()
    }
}

impl SharedChrome {
    pub fn new(exe: impl Into<ExeSource>, profile_dir: ProfileDirProvider) -> Self {
        Self {
            exe: exe.into(),
            profile_dir,
            running: Mutex::new(None),
        }
    }

    /// 在专用 Chrome 里开一个用户看得见的标签，返回它的 `targetId`。地址由调用方先校验。
    pub async fn open_tab(&self, url: &str) -> BackendResult<String> {
        let mut slot = self.running.lock().await;
        let first = self.open_in(&mut slot, url).await;
        // 检查完到建标签之间用户正好把窗口关了：浏览器已经不在，重新启动再开。只重来这一次。
        if first.is_err() && slot.as_mut().is_some_and(|running| !running.usable()) {
            return self.open_in(&mut slot, url).await;
        }
        first
    }

    async fn open_in(&self, slot: &mut Option<Running>, url: &str) -> BackendResult<String> {
        let running = match slot.take() {
            Some(mut current) => {
                if current.usable() {
                    current
                } else {
                    tracing::info!(
                        target: "stabledge::agent_browser",
                        pid = current.process.pid,
                        "shared chrome is gone (window closed by the user?); starting it again"
                    );
                    current.process.kill().await;
                    self.start(EdgeMode::Visible).await?
                }
            }
            None => self.start(EdgeMode::Visible).await?,
        };
        let running = slot.insert(running);
        let created = running
            .cdp
            .send("Target.createTarget", json!({ "url": url }), None)
            .await?;
        let target_id = created
            .get("targetId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                AgentBrowserError::Internal("Target.createTarget returned no targetId".to_string())
            })?
            .to_string();
        if let Some(blank) = running.blank_target.take() {
            let closed = running
                .cdp
                .send("Target.closeTarget", json!({ "targetId": blank }), None)
                .await;
            // 关不掉只是多留一张空白页，不算打开失败。
            if let Err(error) = closed {
                tracing::warn!(
                    target: "stabledge::agent_browser",
                    %error,
                    "could not close the initial blank page of the shared chrome"
                );
            }
        }
        Ok(target_id)
    }

    /// 在固定的资料目录里启动一次，不换目录。用户看的窗口是 [`EdgeMode::Visible`]；清数据时窗口
    /// 没开着，临时起的那一次不带窗口。
    pub(super) async fn start(&self, mode: EdgeMode) -> BackendResult<Running> {
        let exe = self.exe.resolve().await?;
        let profile_dir = (self.profile_dir)();
        let launched = EdgeProcess::launch_in(&exe, &profile_dir, mode).await;
        let LaunchedEdge { process, cdp, .. } = launched.map_err(start_error)?;
        // 问不到也照常用：只是那张空白页不会被关掉。
        let targets = cdp.send("Target.getTargets", json!({}), None).await.ok();
        let blank_target = targets.as_ref().and_then(blank_page_target);
        tracing::info!(
            target: "stabledge::agent_browser",
            pid = process.pid,
            ?mode,
            "shared chrome started (CDP over pipe)"
        );
        Ok(Running {
            process,
            cdp,
            blank_target,
        })
    }

    /// 关掉专用 Chrome（幂等）。先请它自己关，等不到再结束进程。
    ///
    /// 整个过程拿着锁：旧的还没退干净时资料目录还被它占着，这时来的 `open_tab` 等它关完再启动。
    pub async fn shutdown(&self) {
        let mut slot = self.running.lock().await;
        if let Some(running) = slot.take() {
            running.close().await;
        }
    }

    /// 应用退出时的关法：等锁、请它关、等它退三步合起来不超过 `budget`，到时还在就直接结束。
    ///
    /// 用户点了退出，应用不能为了等它像卡死一样。[`Self::shutdown`] 不走这里，照旧给足时间。
    ///
    /// - 到时直接结束的那一次，它可能没来得及把登录写回磁盘。结束靠 drop：按进程组发信号、
    ///   不等回收，所以返回时它可能还差一点才真正消失。
    /// - `budget` 内拿不到锁（`open_tab` 正拿着锁在启动或开标签）：不动它，记一条日志就返回。
    ///   宿主一退调试管道就断，Chrome 发现管道断了自己退；宿主被强行结束时还有看门进程。
    ///   「管道一断它就退」带窗口时没实际跑过，等虚拟机实测。
    pub async fn shutdown_within(&self, budget: Duration) {
        let deadline = Instant::now() + budget;
        let Ok(mut slot) = timeout_at(deadline, self.running.lock()).await else {
            tracing::warn!(
                target: "stabledge::agent_browser",
                "shared chrome is busy at exit; leaving it to pipe closure and the watchdog"
            );
            return;
        };
        let Some(running) = slot.take() else {
            return;
        };
        let close = running.cdp.send("Browser.close", json!({}), None);
        let _ = timeout_at(deadline, close).await;
        let left = deadline.saturating_duration_since(Instant::now());
        if !running.process.exited_within(left).await {
            tracing::warn!(
                target: "stabledge::agent_browser",
                pid = running.process.pid,
                "shared chrome did not exit within the exit budget; killing it"
            );
        }
        // 丢弃即结束：按进程组发信号，不等回收；它已经退了就什么都不发。
        drop(running);
    }
}

/// 启动没成时给调用方的错误：目录被占换成一条说明怎么办的工具错误，别的原样返回。
fn start_error(failure: LaunchFailure) -> AgentBrowserError {
    if !failure.profile_busy() {
        return failure.into();
    }
    tracing::warn!(
        target: "stabledge::agent_browser",
        error = %failure,
        "shared chrome profile is held by another browser instance"
    );
    AgentBrowserError::Unsupported(tagged(CODE_PROFILE_BUSY, NOTE_PROFILE_BUSY))
}

/// 从 `Target.getTargets` 的结果里找启动时自带的那张空白页。
fn blank_page_target(targets: &Value) -> Option<String> {
    targets
        .get("targetInfos")?
        .as_array()?
        .iter()
        .find(|info| info["type"] == PAGE_TARGET && info["url"] == BLANK_URL)?
        .get("targetId")?
        .as_str()
        .map(str::to_string)
}

#[cfg(test)]
#[path = "shared_chrome_tests.rs"]
mod tests;
