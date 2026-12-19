//! 工作区窗口界面进程「退出」时该重载还是放弃的判定（纯状态机，不碰 WebView，不分平台）。
//!
//! 窗口是透明的：界面进程一死就只剩一块看不见、点不到的窗口，用户只能从托盘退出。这里
//! 让第一次崩溃自动重载；时间窗内再崩就放弃重载，由平台薄层弹宿主原生提示框明确报错。
//! 判定不看「页面是否加载成功过」：冷启动时界面一次都没起来也照样走「重载一次 → 再崩就报错」。
//! 薄层调用重载本身失败（拿不到 WebView、调用报错）时也应直接按 [`CrashDecision::GiveUp`] 处理。
//!
//! Windows 薄层在 `webview_process_watch`；Linux 薄层（`webview_process_watch_linux.rs`）接 WebKitGTK 的
//! `web-process-terminated`，把平台事件映射到 [`RendererFailure`] 后复用本模块。
// Linux 薄层只用到其中一部分（WebKitGTK 没有「浏览器进程退出」这一类），别的平台只有测试在用。
#![cfg_attr(not(windows), allow(dead_code))]

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::crash::ExitReason;
use crate::ipc::constants::windows::is_workspace_window;

/// 累计自动重载次数的时间窗：窗口外的旧重载不再计数，之后再崩重新算第一次。
pub(super) const CRASH_RELOAD_WINDOW: Duration = Duration::from_secs(300);
/// 时间窗内最多自动重载几次；用完后再崩就放弃。
pub(super) const MAX_CRASH_AUTO_RELOADS: usize = 1;
/// 崩溃后自动重载记的事件原因（与 unresponsive 自动重载同一类）。
pub(super) const CRASH_RELOAD_REASON: ExitReason = ExitReason::WebviewReload;
/// 崩溃后自动重载落进 exit-history 的 `detail` 前缀（`<prefix> <label>`）。
pub(super) const CRASH_RELOAD_KIND: &str = "renderer_crash_reload";
/// 放弃重载、明确报错时记的事件原因。
pub(super) const CRASH_GIVE_UP_REASON: ExitReason = ExitReason::RendererCrash;
/// 放弃重载落进 exit-history 的 `detail` 前缀（`<prefix> <失败类型> <label>`）。
pub(super) const CRASH_GIVE_UP_KIND: &str = "renderer_crash_give_up";

/// 平台无关的界面进程失败类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum RendererFailure {
    /// 承载页面的渲染进程退出：WebView 本身还在，重载可以恢复
    /// （WebView2 `render_process_exited`）。
    RendererExited,
    /// 承载 WebView 的浏览器 / 宿主进程退出：WebView 已失效，重载救不回来，只能重建
    /// （WebView2 `browser_process_exited`）。
    BrowserExited,
    /// 不影响主框架的失败：子框架渲染进程、GPU 进程等由引擎自行恢复，只记事件。
    Other,
}

/// 收到一次失败后的处理结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum CrashDecision {
    /// 重载该 WebView。
    Reload,
    /// 不再重载：弹原生提示框明确报错，让用户重启或退出。
    GiveUp,
    /// 不处理：非工作区窗口，或失败不影响主框架。
    Ignore,
}

/// 单个 WebView 最近的崩溃自动重载时间。
#[derive(Debug, Default)]
pub(super) struct CrashTracker {
    reloads: VecDeque<Instant>,
}

impl CrashTracker {
    /// 记一次 `label` 窗口在 `now` 发生的 `failure`，返回该怎么处理。只有工作区窗口会被处理。
    pub(super) fn observe(
        &mut self,
        label: &str,
        failure: RendererFailure,
        now: Instant,
    ) -> CrashDecision {
        if !is_workspace_window(label) {
            return CrashDecision::Ignore;
        }
        match failure {
            RendererFailure::Other => CrashDecision::Ignore,
            RendererFailure::BrowserExited => CrashDecision::GiveUp,
            RendererFailure::RendererExited => self.after_renderer_exit(now),
        }
    }

    fn after_renderer_exit(&mut self, now: Instant) -> CrashDecision {
        self.reloads
            .retain(|at| now.saturating_duration_since(*at) <= CRASH_RELOAD_WINDOW);
        if self.reloads.len() >= MAX_CRASH_AUTO_RELOADS {
            return CrashDecision::GiveUp;
        }
        self.reloads.push_back(now);
        CrashDecision::Reload
    }
}

/// 自动重载事件的 `detail`。
pub(super) fn reload_detail(label: &str) -> String {
    format!("{CRASH_RELOAD_KIND} {label}")
}

/// 放弃重载事件的 `detail`；`failure_kind` 是平台事件名（如 `render_process_exited`）。
pub(super) fn give_up_detail(failure_kind: &str, label: &str) -> String {
    format!("{CRASH_GIVE_UP_KIND} {failure_kind} {label}")
}

#[cfg(test)]
#[path = "renderer_crash_tests.rs"]
mod tests;
