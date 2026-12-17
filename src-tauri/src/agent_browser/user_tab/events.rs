//! 指示条事件与进程内租约簿记的接线：把 [`ActingBook`] 产出的 [`ActingEvent`] 发给前端，
//! 并按进行中的租约增减输入钩子的监听目标。
//!
//! 事件（名称常量真相源 `ipc::constants::browser_acting_events`，payload 真相源 `ipc::payloads`）：
//! - `browser_tab_agent_acting_started` `{ tab_id, thread_id }`
//! - `browser_tab_agent_acting_step` `{ tab_id, thread_id, step }`（step 为 i18n key）
//! - `browser_tab_agent_acting_ended` `{ tab_id, thread_id, reason }`
//!
//! payload 不含页面内容、输入文本或 URL。

use super::acting::{ActingBook, ActingEvent, EndReason};
use super::input_watch;
use crate::agent_browser::AgentBrowserError;
use crate::ipc::constants::{browser_acting_events as events, windows as win_labels};
use crate::ipc::payloads::{
    BrowserTabAgentActingEndedPayload, BrowserTabAgentActingStartedPayload,
    BrowserTabAgentActingStepPayload,
};
use std::sync::{LazyLock, Mutex};

static BOOK: LazyLock<Mutex<ActingBook>> = LazyLock::new(|| Mutex::new(ActingBook::default()));

fn with_book<T>(f: impl FnOnce(&mut ActingBook) -> T) -> T {
    let mut guard = BOOK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    f(&mut guard)
}

fn emit(event: ActingEvent) {
    let Ok(app) = crate::host::context() else {
        return;
    };
    let sent = match event {
        ActingEvent::Started { tab_id, thread_id } => app.emit_to(
            win_labels::MAIN,
            events::BROWSER_TAB_AGENT_ACTING_STARTED,
            BrowserTabAgentActingStartedPayload { tab_id, thread_id },
        ),
        ActingEvent::Step {
            tab_id,
            thread_id,
            step,
        } => app.emit_to(
            win_labels::MAIN,
            events::BROWSER_TAB_AGENT_ACTING_STEP,
            BrowserTabAgentActingStepPayload {
                tab_id,
                thread_id,
                step: step.to_string(),
            },
        ),
        ActingEvent::Ended {
            tab_id,
            thread_id,
            reason,
        } => app.emit_to(
            win_labels::MAIN,
            events::BROWSER_TAB_AGENT_ACTING_ENDED,
            BrowserTabAgentActingEndedPayload {
                tab_id,
                thread_id,
                reason: reason.wire().to_string(),
            },
        ),
    };
    if let Err(error) = sent {
        tracing::warn!(target: "stabledge::agent_browser", %error, "emit agent acting event failed");
    }
}

fn emit_all(events: Vec<ActingEvent>) {
    events.into_iter().for_each(emit);
}

/// 钩子回调：用户在页面里点击 / 按键。
fn on_takeover(tab_id: String) {
    let ended = with_book(|b| b.took_over(&tab_id));
    if !ended.is_empty() {
        tracing::info!(target: "stabledge::agent_browser", tab = %tab_id, "user took over tab");
        emit_all(ended);
        refresh_watch_detached();
    }
}

/// 按进行中的租约重设钩子目标（取 HWND 要上 UI 线程，异步完成）。
async fn refresh_watch() {
    let tabs = with_book(|b| b.acting_tabs());
    let mut targets = Vec::with_capacity(tabs.len());
    for tab in tabs {
        if let Ok(webview) = super::target::user_tab_webview(&tab) {
            if let Some(hwnd) = input_watch::container_hwnd(webview).await {
                targets.push((tab, hwnd));
            }
        }
    }
    input_watch::set_targets(targets, on_takeover);
}

fn refresh_watch_detached() {
    crate::runtime::spawn_background(refresh_watch());
}

/// 写动作前检查（停止 → 接手 → 页面变化）。
pub fn check_before_write(tab_id: &str, current_url: &str) -> Result<(), AgentBrowserError> {
    with_book(|b| b.check_before_write(tab_id, current_url))
}

/// 写动作开始执行：记一步并确保钩子已监听该标签。
pub async fn begin_step(tab_id: &str, thread_id: &str, step: &'static str) {
    let events = with_book(|b| b.step(tab_id, thread_id, step));
    let started = events
        .iter()
        .any(|e| matches!(e, ActingEvent::Started { .. }));
    emit_all(events);
    if started {
        refresh_watch().await;
    }
}

/// 写动作完成后记下页面 URL。
pub fn note_url(tab_id: &str, url: &str) {
    with_book(|b| b.note_url(tab_id, url));
}

/// 读取用户页面后更新已知 URL（读后再写不算 `PAGE_CHANGED`）。
pub fn note_read(tab_id: &str, url: &str) {
    with_book(|b| b.note_read(tab_id, url));
}

/// 用户点「停止」（`browser_tab_agent_stop`）。返回是否真的停了一个进行中的租约。
pub fn stop(tab_id: &str) -> bool {
    let ended = with_book(|b| b.stop(tab_id));
    let stopped = !ended.is_empty();
    emit_all(ended);
    if stopped {
        refresh_watch_detached();
    }
    stopped
}

/// 新一轮开始（宿主 `agent_send_message`）：解除停止 / 接手。
pub fn on_turn_start(thread_id: &str) {
    with_book(|b| b.start_turn(thread_id));
}

/// 本轮结束：进行中的租约发 `ended(done|error)`。
pub fn on_turn_end(thread_id: &str, succeeded: bool) {
    let reason = if succeeded {
        EndReason::Done
    } else {
        EndReason::Error
    };
    let ended = with_book(|b| b.end_turn(thread_id, reason));
    if !ended.is_empty() {
        emit_all(ended);
        refresh_watch_detached();
    }
}
