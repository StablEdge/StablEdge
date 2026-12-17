//! 纯终端宿主的 `AppState` 持有方：进程级 `OnceLock`，注册一次、进程退出前一直在。
//!
//! 同一个类型同时是 [`HostStateSource`]（`host::app_state()` 从这里取）和 [`StateHost`]
//! （`AppState::initialize_on` 往这里放）。

use super::super::context::HostStateSource;
use crate::state::{AppState, StateHost};
use std::path::PathBuf;
use std::sync::OnceLock;

static STATE: OnceLock<AppState> = OnceLock::new();

/// 纯终端宿主的 `AppState` 来源与持有方（无状态，数据在进程级 [`STATE`]）。
#[derive(Debug, Clone, Copy, Default)]
pub struct HeadlessState;

impl HostStateSource for HeadlessState {
    fn state(&self) -> Option<&AppState> {
        STATE.get()
    }
}

impl StateHost for HeadlessState {
    fn resource_dir(&self) -> Option<PathBuf> {
        crate::host::context()
            .ok()
            .and_then(|host| host.paths().resource_dir())
    }

    fn register(&self, state: AppState) {
        if STATE.set(state).is_err() {
            tracing::warn!(
                target: super::super::constants::HOST_LOG_TARGET,
                "AppState already registered; keeping the first one"
            );
        }
    }

    fn start_after_register(&self) {
        // 对话定时（到期在宿主里直接起一轮）；任务中心调度器只给工作区窗口发事件，终端宿主不起（到期由 `task_sched::headless_due` 记 skipped）。
        crate::task_sched::thread::tick::start();
        // CI/CD：跟踪项持久化在 `<user_root>/cicd/`，冷启动后接着跟踪未结束的运行。
        crate::cicd::tracker::start();
    }
}
