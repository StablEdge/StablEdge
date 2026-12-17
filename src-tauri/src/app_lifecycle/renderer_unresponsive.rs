//! 主窗口渲染进程「无响应」时是否自动重载的判定（纯状态机，不碰 WebView）。
//!
//! WebView2 在用户与卡死页面交互时会反复报 `render_process_unresponsive`；宿主原先只记事件，
//! 主窗口连报两次后一直卡到用户从托盘退出。这里在时间窗内累计到阈值就要求重载；两次自动重载
//! 之间留冷却期，页面一加载就又卡住时不会陷入重载循环。实际调用 `Reload` 的薄层在
//! `webview_process_watch`。

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use crate::ipc::constants::windows::MAIN;

/// 时间窗内累计到这么多次 unresponsive 就自动重载。
pub(super) const AUTO_RELOAD_UNRESPONSIVE_COUNT: usize = 2;
/// 累计 unresponsive 的时间窗：超出窗口的旧记录不再计数。
pub(super) const AUTO_RELOAD_WINDOW: Duration = Duration::from_secs(180);
/// 两次自动重载之间的冷却期：期间再达到阈值也不重载，只记日志。
pub(super) const AUTO_RELOAD_COOLDOWN: Duration = Duration::from_secs(120);
/// 自动重载落进 exit-history 的 `detail` 前缀（`<kind> <label>`，与渲染进程失败记录同形）。
pub(super) const AUTO_RELOAD_KIND: &str = "renderer_auto_reload";

/// 收到一次 unresponsive 后的处理结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum UnresponsiveDecision {
    /// 重载主 WebView。
    Reload,
    /// 不处理：未达阈值，或不是主窗口。
    Ignore,
    /// 已达阈值但仍在上次自动重载的冷却期内：只记日志。
    Cooldown,
}

/// 单个 WebView 的 unresponsive 计数与上次自动重载时间。
#[derive(Debug, Default)]
pub(super) struct UnresponsiveTracker {
    recent: VecDeque<Instant>,
    last_reload: Option<Instant>,
}

impl UnresponsiveTracker {
    /// 记一次 `label` 窗口在 `now` 收到的 unresponsive，返回该怎么处理。只有主窗口会被重载。
    pub(super) fn observe(&mut self, label: &str, now: Instant) -> UnresponsiveDecision {
        if label != MAIN {
            return UnresponsiveDecision::Ignore;
        }
        self.recent
            .retain(|at| now.saturating_duration_since(*at) <= AUTO_RELOAD_WINDOW);
        self.recent.push_back(now);
        while self.recent.len() > AUTO_RELOAD_UNRESPONSIVE_COUNT {
            self.recent.pop_front();
        }
        if self.recent.len() < AUTO_RELOAD_UNRESPONSIVE_COUNT {
            return UnresponsiveDecision::Ignore;
        }
        let cooling = self
            .last_reload
            .is_some_and(|at| now.saturating_duration_since(at) < AUTO_RELOAD_COOLDOWN);
        if cooling {
            return UnresponsiveDecision::Cooldown;
        }
        self.recent.clear();
        self.last_reload = Some(now);
        UnresponsiveDecision::Reload
    }
}

#[cfg(test)]
#[path = "renderer_unresponsive_tests.rs"]
mod tests;
