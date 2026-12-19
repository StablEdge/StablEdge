//! 统一关停（从 `agent_browser/mod.rs` 拆出，路径经 `pub use` 不变），和关停时要一并带走的
//! 专用 Chrome 在 [`AgentBrowserState`] 上的接线，以及关停收尾时清空会话簿记的 `clear_sessions`。

use super::edge::shared_chrome::SharedChrome;
use super::AgentBrowserState;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::RwLock;

/// 应用退出时关专用 Chrome 的总时限，等锁也算在内（见 [`SharedChrome::shutdown_within`]）。
/// 和退出收尾里旁边几步（结束终端、等 sidecar 的锁）的上限是同一个量级。
const EXIT_SHARED_CHROME_BUDGET: Duration = Duration::from_secs(2);

/// 关停全部 agent 浏览器实例并清空会话登记。
///
/// 退出登录、切换账号、重置数据都必须经过这里；宿主退出经过 [`shutdown_all_on_exit`]。
/// 宿主进程消失时 Edge 有 Job Object 与「调试管道断开即自行关闭」两条兜底，但退出登录、
/// 切换账号时宿主还活着，只能靠这里收。
/// Linux 上用户看得见的专用 Chrome 也在这里关：它的资料目录同样跟着账号走，留着就会把旧账号
/// 登录过的网站带到新账号。
pub async fn shutdown_all(state: &RwLock<AgentBrowserState>) {
    shutdown_with(state, None).await;
}

/// 应用退出时的关停：和 [`shutdown_all`] 只差一处，专用 Chrome 限时关，到时还在就直接结束。
///
/// 只给退出收尾（`app_lifecycle/run_events.rs`）用：用户点了退出，应用不能像卡死一样等它。
/// 另外三条路宿主还要接着跑，用不限时的那个，让它把登录写回磁盘。
pub async fn shutdown_all_on_exit(state: &RwLock<AgentBrowserState>) {
    shutdown_with(state, Some(EXIT_SHARED_CHROME_BUDGET)).await;
}

/// `chrome_budget` 为 `None` 时专用 Chrome 不限时关。
async fn shutdown_with(state: &RwLock<AgentBrowserState>, chrome_budget: Option<Duration>) {
    let (backend, shared_chrome) = {
        let state = state.read().await;
        (state.backend(), state.shared_chrome())
    };
    if let Err(error) = backend.shutdown_all().await {
        tracing::warn!(
            target: "stabledge::agent_browser",
            %error,
            "agent browser shutdown_all failed; job object / pipe closure will reap leftovers"
        );
    }
    if let Some(shared_chrome) = shared_chrome {
        match chrome_budget {
            Some(budget) => shared_chrome.shutdown_within(budget).await,
            None => shared_chrome.shutdown().await,
        }
    }
    state.write().await.clear_sessions();
}

impl AgentBrowserState {
    /// 接上专用 Chrome（应用启动时，见 `startup.rs`）；这个平台没有时传 `None`。
    pub fn with_shared_chrome(mut self, chrome: Option<Arc<SharedChrome>>) -> Self {
        self.shared_chrome = chrome;
        self
    }

    /// 专用 Chrome（克隆 `Arc`，调用方应在释放状态锁后再 await）。没接上（非 Linux）返回 `None`。
    pub fn shared_chrome(&self) -> Option<Arc<SharedChrome>> {
        self.shared_chrome.clone()
    }

    /// 清空全部会话簿记（后端进程已由调用方关停）。
    pub fn clear_sessions(&mut self) {
        self.sessions_by_thread.clear();
        self.redactions.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_browser::backend::mock::MockBackend;
    use std::path::PathBuf;

    const THREAD: &str = "thread-1";
    const SHUTDOWN_CALL: &str = "shutdown_all";
    const TIME_BOXED_CALL: &str = "agent_browser::shutdown_all_on_exit(&state.agent_browser)";
    const PATIENT_CALL: &str = "agent_browser::shutdown_all(&";

    /// 一个从没启动过的专用 Chrome：这里只关不开，路径和目录都不会被用到。
    fn idle_chrome() -> Arc<SharedChrome> {
        let exe = PathBuf::from("never-started-browser");
        Arc::new(SharedChrome::new(
            exe,
            Arc::new(|| PathBuf::from("never-used-profile")),
        ))
    }

    #[test]
    fn the_state_has_no_shared_chrome_until_one_is_attached() {
        let state = AgentBrowserState::default();
        assert!(state.shared_chrome().is_none());
        let chrome = idle_chrome();
        let state = state.with_shared_chrome(Some(Arc::clone(&chrome)));
        let attached = state.shared_chrome().expect("attached");
        assert!(Arc::ptr_eq(&attached, &chrome));
    }

    /// 这个平台没有专用 Chrome、或有但没开着：关停都不出错，后端照样被关，会话登记照样清空。
    #[tokio::test]
    async fn shutdown_all_stops_the_backend_with_or_without_a_shared_chrome() {
        for chrome in [None, Some(idle_chrome())] {
            let mock = Arc::new(MockBackend::default());
            let state = AgentBrowserState::with_backend(mock.clone());
            let mut state = state.with_shared_chrome(chrome);
            state.record_tab(THREAD, "agent-thread-1", "https://example.com/");
            let state = RwLock::new(state);
            shutdown_all(&state).await;
            assert!(mock.calls().iter().any(|call| call == SHUTDOWN_CALL));
            assert!(state.read().await.session_threads().is_empty());
        }
    }

    /// 退出时的那个版本对后端和会话登记做的事一样；专用 Chrome 没开着时不占时限。
    #[tokio::test]
    async fn the_exit_shutdown_stops_the_backend_and_clears_sessions_too() {
        let mock = Arc::new(MockBackend::default());
        let state = AgentBrowserState::with_backend(mock.clone());
        let mut state = state.with_shared_chrome(Some(idle_chrome()));
        state.record_tab(THREAD, "agent-thread-1", "https://example.com/");
        let state = RwLock::new(state);
        let started = std::time::Instant::now();
        shutdown_all_on_exit(&state).await;
        assert!(started.elapsed() < EXIT_SHARED_CHROME_BUDGET);
        assert!(mock.calls().iter().any(|call| call == SHUTDOWN_CALL));
        assert!(state.read().await.session_threads().is_empty());
    }

    /// 退出收尾必须用限时的那个：用了不限时的，专用 Chrome 卡住时应用要多等好几秒才退得掉。
    /// 写了限时的关法却没接到退出那条路上，出过一次，所以直接看源码钉住。
    /// 退出收尾在 domode 里挪进了 `host::shutdown`（图形版与纯终端宿主共用），run_events 只转调它。
    #[test]
    fn the_exit_path_calls_the_time_boxed_shutdown() {
        let run_events = include_str!("../app_lifecycle/run_events.rs");
        assert!(run_events.contains("host::shutdown::run_exit_cleanup("));
        let exit_path = include_str!("../host/shutdown.rs");
        assert!(exit_path.contains(TIME_BOXED_CALL));
        assert!(!exit_path.contains(PATIENT_CALL));
    }

    /// 另外两处调用方（账号切换、重置数据）宿主还要接着跑，必须是不限时的那个。
    #[test]
    fn the_paths_that_keep_the_host_running_stay_patient() {
        let account_switch = include_str!("../state/account_switch.rs");
        let storage_reset = include_str!("../commands/storage_reset_core/teardown.rs");
        for source in [account_switch, storage_reset] {
            assert!(source.contains(PATIENT_CALL));
            assert!(!source.contains("shutdown_all_on_exit"));
        }
    }
}
