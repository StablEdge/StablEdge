//! 应用运行时的轮询循环：启动后稍等一会儿先补拉一轮，之后按固定间隔轮询；
//! 「立即拉取」命令唤醒它提前跑一轮。本机没运行时不接单，下次启动由补拉追上。
//!
//! 每轮开始时取当前账号作用域（user_root、tenant、user_hash、sidecar 端口），切换账号后自然换库。

use super::poller::TickReport;
use super::tick_report::IntakeTickSummary;
use super::types::IssueIntakeChangedPayload;
use crate::ipc::constants::events::ISSUE_INTAKE_CHANGED;
use std::sync::{Mutex, OnceLock};
use tokio::sync::Notify;

// 轮询循环（`spawn`）在子模块里。
mod run_loop;
pub use run_loop::spawn;

/// 最近一轮的结果（本进程内）。
#[derive(Debug, Clone, Default)]
pub struct PollStatus {
    pub last_poll_at: Option<i64>,
    pub last_error: Option<String>,
}

static STATUS: Mutex<PollStatus> = Mutex::new(PollStatus {
    last_poll_at: None,
    last_error: None,
});

/// 最近一轮的摘要（设置页「最近研判」）；本进程还没跑过一轮时为 `None`。
static LAST_REPORT: Mutex<Option<IntakeTickSummary>> = Mutex::new(None);

pub fn last_report() -> Option<IntakeTickSummary> {
    LAST_REPORT.lock().ok().and_then(|r| r.clone())
}

fn wake() -> &'static Notify {
    static WAKE: OnceLock<Notify> = OnceLock::new();
    WAKE.get_or_init(Notify::new)
}

pub fn status() -> PollStatus {
    STATUS.lock().map(|s| s.clone()).unwrap_or_default()
}

/// 「立即拉取」：唤醒轮询循环。
pub fn poll_now() {
    wake().notify_one();
}

/// 全窗口广播待接入有变化；`intake_id` 为空表示整表重读。待接入事件（如「放开」执行封顶）会改变
/// 封顶推导，先让短缓存失效（没有窗口时也失效）。纯终端宿主另外比对出新待办发提醒（`notify_new`）。
pub fn announce(intake_id: Option<&str>) {
    use crate::issues::exec_cap_cache::{invalidate, INVALIDATE_INTAKE_CHANGED};
    invalidate(INVALIDATE_INTAKE_CHANGED);
    super::notify_new::refresh();
    crate::mobile::inbox_watch::kick();
    let Ok(app) = crate::host::context() else {
        return;
    };
    let payload = IssueIntakeChangedPayload {
        intake_id: intake_id.map(str::to_owned),
    };
    if let Err(error) = app.emit(ISSUE_INTAKE_CHANGED, payload) {
        tracing::warn!(%error, "emit issue_intake_changed failed");
    }
}

fn record(report: &TickReport, now: i64) {
    if let Ok(mut status) = STATUS.lock() {
        status.last_poll_at = Some(now);
        status.last_error = (!report.errors.is_empty()).then(|| report.errors.join("; "));
    }
    if let Ok(mut last) = LAST_REPORT.lock() {
        *last = Some(report.summary(now));
    }
    for error in &report.errors {
        tracing::warn!(%error, "issues intake: 轮询出错");
    }
    if report.changed() {
        announce(None);
        crate::issues::events::changed_many(&report.auto_accepted);
        crate::issues::events::changed_many(&report.issues);
    }
}
