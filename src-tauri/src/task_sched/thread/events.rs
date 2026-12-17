//! 写操作的结果与提交后要广播的事件（`thread_schedule_changed` / `thread_schedule_run_changed`，
//! `docs/events.md` §2.53 / §2.54）。广播 best-effort：前端在启动、获得焦点时还会主动补拉。

use super::types::{ThreadScheduleChangedPayload, ThreadScheduleRunChangedPayload};
use crate::ipc::constants::thread_events::{THREAD_SCHEDULE_CHANGED, THREAD_SCHEDULE_RUN_CHANGED};

/// 一次写入里攒下的事件，事务提交后由 [`notify`] 发出。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Changes {
    pub schedules: Vec<ThreadScheduleChangedPayload>,
    pub runs: Vec<ThreadScheduleRunChangedPayload>,
}

impl Changes {
    pub(crate) fn extend(&mut self, other: Changes) {
        self.schedules.extend(other.schedules);
        self.runs.extend(other.runs);
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.schedules.is_empty() && self.runs.is_empty()
    }
}

/// 写操作的返回值连同要广播的事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Applied<T> {
    pub value: T,
    pub changes: Changes,
}

impl<T> Applied<T> {
    pub(crate) fn quiet(value: T) -> Self {
        Self {
            value,
            changes: Changes::default(),
        }
    }
}

pub(crate) fn notify(changes: &Changes) {
    if changes.is_empty() {
        return;
    }
    let Ok(app) = crate::host::context() else {
        return;
    };
    for payload in &changes.schedules {
        if let Err(error) = app.emit(THREAD_SCHEDULE_CHANGED, payload) {
            tracing::warn!(%error, "emit thread_schedule_changed failed");
        }
    }
    for payload in &changes.runs {
        if let Err(error) = app.emit(THREAD_SCHEDULE_RUN_CHANGED, payload) {
            tracing::warn!(%error, "emit thread_schedule_run_changed failed");
        }
    }
}
