//! 会话循环：每个专注会话一个后台任务，按 [`TICK`] 看一眼闸门，到点就起一轮（[`super::fire`]）；
//! 宿主盯梢停了在这里判丢失、找回窗口。会话被移出登记表后，事件通道随之关闭，循环退出。

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tokio::sync::mpsc;
use tokio::time::MissedTickBehavior;

use super::entry::WatchKind;
use super::fire;
use super::gate::Poll;
use super::lost::{classify_stop, resolve_window, LostReason, SavedWindow, StopOutcome};
use super::registry::{self, now_ms, RunnerEvent};
use super::self_pids::SelfExclusion;
use super::targets::{self, key_of};
#[cfg(feature = "focus-screen")]
use crate::focus::capture;
use crate::focus::capture::{FocusTarget, WindowInfo};
use crate::tui_bridge::broadcast;
use crate::tui_bridge::protocol::events;
use crate::tui_bridge::LOG_TARGET;

/// 多久看一次闸门。闸门里最短的时间是 2.5 秒的静置，250ms 的误差看不出来。
const TICK: Duration = Duration::from_millis(250);
/// `focus_stopped.reason`：客户端叫停 / 发起专注的连接断了。
pub(super) const END_REQUESTED: &str = "requested";
pub(super) const END_DISCONNECTED: &str = "disconnected";

/// 这条对话现在有没有流在跑（不论谁发的）。
pub(super) async fn thread_busy(thread_id: &str) -> bool {
    crate::host::app_state()
        .stream_abort
        .read()
        .await
        .active_streams()
        .iter()
        .any(|stream| stream.thread_id == thread_id)
}

/// 广播一次会话状态（会话已经没了就不发）。
pub(super) fn publish_status(thread_id: &str) {
    let now = now_ms();
    if let Some(status) = registry::with_session(thread_id, |s| s.status_json(now)) {
        broadcast::publish(events::FOCUS_STATUS, status);
    }
}

/// 结束一条对话的专注：叫停全部宿主盯梢、广播 `focus_stopped`。没有会话返回 `false`。
pub(super) fn end(thread_id: &str, reason: &str) -> bool {
    let Some(session) = registry::remove(thread_id) else {
        return false;
    };
    targets::stop_host_watches(&session.host_ids());
    drop(session);
    tracing::info!(target: LOG_TARGET, reason, "tui focus session ended");
    broadcast::publish(
        events::FOCUS_STOPPED,
        json!({ "thread_id": thread_id, "reason": reason }),
    );
    true
}

pub(super) fn spawn_loop(
    thread_id: String,
    gen: u64,
    mut rx: mpsc::UnboundedReceiver<RunnerEvent>,
) {
    crate::runtime::spawn_background(async move {
        let mut tick = tokio::time::interval(TICK);
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                event = rx.recv() => match event {
                    Some(RunnerEvent::Stopped { watch_id, reason }) => {
                        on_watch_stopped(&thread_id, gen, &watch_id, &reason).await;
                    }
                    None => break,
                },
                _ = tick.tick() => {
                    if !step(&thread_id, gen).await {
                        break;
                    }
                }
            }
        }
    });
}

/// 看一眼闸门；会话没了返回 `false`。
async fn step(thread_id: &str, gen: u64) -> bool {
    let busy = thread_busy(thread_id).await;
    let now = now_ms();
    let polled = registry::with_session_gen(thread_id, gen, |s| {
        s.gate.set_busy(now, busy);
        let expired = s.gate.expire_rate_limit(now);
        let live: HashSet<String> = s
            .watches
            .iter()
            .filter(|w| w.is_live())
            .map(|w| w.watch_id.clone())
            .collect();
        (s.gate.poll(now, |id| live.contains(id)), expired)
    });
    let Some((poll, expired)) = polled else {
        return false;
    };
    match poll {
        Poll::Fire(batch) => {
            let thread_id = thread_id.to_owned();
            crate::runtime::spawn_background(async move {
                fire::fire(thread_id, gen, batch).await;
            });
        }
        Poll::RateLimited { .. } => publish_status(thread_id),
        Poll::Idle if expired => publish_status(thread_id),
        Poll::Idle => {}
    }
    true
}

/// 一个目标的宿主盯梢停了：判丢失，窗口先试着找回。
async fn on_watch_stopped(thread_id: &str, gen: u64, watch_id: &str, reason: &str) {
    let info = registry::with_session_gen(thread_id, gen, |s| {
        let exclusion = s.self_exclusion.clone();
        s.watches
            .iter()
            .find(|w| w.watch_id == watch_id)
            .map(|w| (w.kind, w.saved_window.clone(), exclusion))
    })
    .flatten();
    let Some((kind, saved, exclusion)) = info else {
        return;
    };
    let outcome = match classify_stop(kind.stopped(), reason) {
        StopOutcome::Ignore => return,
        StopOutcome::Lost(lost) => Err(lost),
        StopOutcome::ResolveWindow => find_window(saved, exclusion).await,
    };
    let changed = registry::with_session_gen(thread_id, gen, |s| {
        let exclusion = s.self_exclusion.clone();
        let Some(watch) = s.watch_mut(watch_id) else {
            return false;
        };
        if !watch.is_live() || watch.host_watch_id.is_some() {
            return false;
        }
        match outcome {
            Ok(window) => {
                let target = FocusTarget::Window { hwnd: window.hwnd };
                watch.host_watch_id = targets::start_host_watch(
                    WatchKind::Window,
                    Some(&target),
                    None,
                    &watch.regions,
                    &exclusion,
                );
                watch.key = key_of(&target);
                watch.target = Some(target);
                watch.saved_window = Some(SavedWindow {
                    hwnd: window.hwnd,
                    process_name: window.process_name,
                    title: window.title,
                });
            }
            Err(lost) => watch.lost = Some(lost),
        }
        true
    });
    if changed == Some(true) {
        publish_status(thread_id);
    }
}

/// 在当前窗口里找回原来那扇（终端版自己的窗口不算候选）。
async fn find_window(
    saved: Option<SavedWindow>,
    exclusion: Arc<SelfExclusion>,
) -> Result<WindowInfo, LostReason> {
    let Some(saved) = saved else {
        return Err(LostReason::FrameLost);
    };
    tokio::task::spawn_blocking(move || {
        let windows: Vec<WindowInfo> = current_windows()
            .into_iter()
            .filter(|w| !exclusion.excludes(w))
            .collect();
        resolve_window(&saved, &windows).cloned()
    })
    .await
    .unwrap_or(Err(LostReason::FrameLost))
}

/// 当前的应用窗口（阻塞调用）。
#[cfg(feature = "focus-screen")]
fn current_windows() -> Vec<WindowInfo> {
    capture::list_windows()
}

/// 纯终端宿主（没开 `focus-screen`）不枚举窗口，也不会有窗口目标：按没有窗口算。
#[cfg(not(feature = "focus-screen"))]
fn current_windows() -> Vec<WindowInfo> {
    Vec::new()
}
