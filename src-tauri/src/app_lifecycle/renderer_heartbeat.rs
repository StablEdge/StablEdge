//! 工作区窗口前端心跳：周期记录渲染进程的内存、长任务与每路流的事件速率；心跳超时没到就记一条 `renderer_stall` 退出原因事件。
//!
//! 为什么要有：11-22 用户界面整体卡死，渲染主线程卡住比 WebView2 报 unresponsive 早约 4.5 分钟，
//! 宿主那时还在往卡住的页面推流，日志里却没有任何前端内存 / 负载数据。前端约每 30 秒
//! 发一次心跳（`diagnostics_renderer_heartbeat`，间隔见前端 `RENDERER_HEARTBEAT_INTERVAL_MS`），这里：
//!
//! - 记下每个窗口最近一次心跳；值得看的（长任务多、内存大）每次都写 host.log，平常每 [`LOG_EVERY_N_BEATS`] 次写一行，卡死前的走势在日志里有据可查。
//! - 后台线程每 [`TICK`] 查一次：页面可见时超过 [`STALL_AFTER`] 没来心跳，记一条事件（每个窗口每次卡住只记一次）并写 error 日志，带上最后一次心跳的数据；之后心跳恢复时写一行恢复耗时。页面不可见（最小化 / 被遮挡）时 WebView 会限流定时器，阈值放宽到 [`HIDDEN_STALL_AFTER`]。
//! - 宿主自己被挂起（系统睡眠）时检查线程也停了：两次检查间隔异常长就只重置计时，不算卡死。
//! - 窗口销毁、页面重新加载时忘掉该窗口的心跳记录，避免误报。页面开始加载后超过 `first_beat::FIRST_BEAT_DEADLINE` 还没有第一次心跳，同样记一条卡死事件（见 `first_beat`）。
//!
//! 只认工作区窗口（`main` / `workspace-*`），由命令入口过滤。与 `webview_process_watch`（进程崩溃 / unresponsive 事件）互不依赖。

use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, Once};
use std::time::{Duration, Instant};

use tauri::{RunEvent, Runtime};

use crate::ipc::constants::windows::is_workspace_window;

const LOG_TARGET: &str = "stabledge::renderer_heartbeat";
const PLUGIN_NAME: &str = "renderer-heartbeat";

/// 前端发心跳的间隔（与前端 `RENDERER_HEARTBEAT_INTERVAL_MS` 一致），只用于测试。
#[cfg(test)]
pub(crate) const HEARTBEAT_EXPECTED_INTERVAL: Duration = Duration::from_secs(30);
/// 页面可见时多久没心跳算卡死。
pub(crate) const STALL_AFTER: Duration = Duration::from_secs(90);
/// 页面不可见时的阈值：WebView 对隐藏页面的定时器限流到约每分钟一次。
pub(crate) const HIDDEN_STALL_AFTER: Duration = Duration::from_secs(300);
/// 检查线程的周期。
pub(crate) const TICK: Duration = Duration::from_secs(15);
/// 两次检查的间隔超过它，说明宿主自己被挂起过（睡眠 / 调试暂停），只重置计时。
pub(crate) const SUSPEND_GAP: Duration = Duration::from_secs(45);
/// 平常每多少次心跳写一行日志（30 秒一次心跳时约 5 分钟一行）。
pub(crate) const LOG_EVERY_N_BEATS: u64 = 10;
/// 每个窗口保留最近几次心跳（约 3 分钟），卡死时整段写进日志，看内存 / 长任务的走势。
pub(crate) const RECENT_SAMPLES: usize = 6;

#[path = "renderer_heartbeat_first_beat.rs"]
mod first_beat;
use first_beat::{FirstBeatMissing, FirstBeatWatch};
#[cfg(test)]
pub(crate) use first_beat::{FIRST_BEAT_DEADLINE, FIRST_BEAT_MISSING};
#[path = "renderer_heartbeat_report.rs"]
mod report;
#[path = "renderer_heartbeat_sample.rs"]
mod sample;
pub use sample::RendererHeartbeat;
#[cfg(test)]
pub(crate) use sample::{RendererStreamRate, MAX_STREAMS, MAX_TOP_CHARS, NOTABLE_LONG_TASK_MS};

/// 一次心跳之后该写什么日志。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum BeatOutcome {
    /// 不写。
    Quiet,
    /// 写一行常规记录。
    Log,
    /// 长任务多或堆大：写 warn，并带上前一次心跳的摘要（卡顿前的内存）。
    Notable { previous: Option<String> },
    /// 之前判过卡死，现在恢复了：卡了多久。
    Recovered(Duration),
}

/// 判定出的一次卡死。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct StallReport {
    pub label: String,
    pub silent_for: Duration,
    pub last: RendererHeartbeat,
    /// 最近几次心跳的摘要，从旧到新（含 `last`）。
    pub recent: Vec<String>,
}

impl StallReport {
    /// 事件 detail（会再被截断到 `DETAIL_MAX_CHARS`）：窗口、静默秒数、最后一次心跳摘要。
    pub(crate) fn detail(&self) -> String {
        format!(
            "{} silent {}s; last {}",
            self.label,
            self.silent_for.as_secs(),
            self.last.summary()
        )
    }
}

#[derive(Debug)]
struct Watch {
    last_at: Instant,
    /// 最近的心跳，从旧到新，至少一条。
    recent: VecDeque<RendererHeartbeat>,
    beats: u64,
    stalled: bool,
}

impl Watch {
    fn new(now: Instant, sample: RendererHeartbeat) -> Self {
        Self {
            last_at: now,
            recent: VecDeque::from([sample]),
            beats: 0,
            stalled: false,
        }
    }

    /// 最近一次心跳。按不变量一定有，但这条路在主线程上跑，不用 `expect`，由调用方处理 `None`。
    fn last(&self) -> Option<&RendererHeartbeat> {
        self.recent.back()
    }

    fn push(&mut self, sample: RendererHeartbeat) {
        if self.recent.len() >= RECENT_SAMPLES {
            self.recent.pop_front();
        }
        self.recent.push_back(sample);
    }
}

/// 纯逻辑：各窗口最近的心跳与卡死判定。时间由调用方传入，便于测试。
#[derive(Debug, Default)]
pub(crate) struct HeartbeatMonitor {
    windows: HashMap<String, Watch>,
    first: FirstBeatWatch,
    last_tick: Option<Instant>,
}

impl HeartbeatMonitor {
    pub(crate) fn beat(
        &mut self,
        label: &str,
        sample: RendererHeartbeat,
        now: Instant,
    ) -> BeatOutcome {
        self.first.disarm(label);
        let sample = sample.sanitized();
        let notable = sample.notable();
        match self.windows.get_mut(label) {
            Some(watch) => {
                let silent_for = now.saturating_duration_since(watch.last_at);
                let was_stalled = watch.stalled;
                let previous = watch
                    .last()
                    .filter(|_| notable)
                    .map(RendererHeartbeat::summary);
                watch.last_at = now;
                watch.push(sample);
                watch.beats += 1;
                watch.stalled = false;
                if was_stalled {
                    BeatOutcome::Recovered(silent_for)
                } else if notable {
                    BeatOutcome::Notable { previous }
                } else if watch.beats % LOG_EVERY_N_BEATS == 0 {
                    BeatOutcome::Log
                } else {
                    BeatOutcome::Quiet
                }
            }
            None => {
                self.windows
                    .insert(label.to_string(), Watch::new(now, sample));
                if notable {
                    BeatOutcome::Notable { previous: None }
                } else {
                    BeatOutcome::Log
                }
            }
        }
    }

    pub(crate) fn forget(&mut self, label: &str) {
        self.windows.remove(label);
        self.first.disarm(label);
    }

    /// 页面开始（重新）加载：忘掉旧页面的心跳，从 `now` 起等新页面的第一次心跳。
    pub(crate) fn page_started(&mut self, label: &str, now: Instant) {
        self.windows.remove(label);
        self.first.arm(label, now);
    }

    /// 在 [`Self::tick`] 之后调：返回新超时、还没有第一次心跳的窗口。
    pub(crate) fn overdue_first_beats(&mut self, now: Instant) -> Vec<FirstBeatMissing> {
        self.first.overdue(now)
    }

    /// 一次检查：返回新判定的卡死（每个窗口每次卡住只报一次）。
    pub(crate) fn tick(&mut self, now: Instant) -> Vec<StallReport> {
        let previous = self.last_tick.replace(now);
        if previous.is_some_and(|at| now.saturating_duration_since(at) > SUSPEND_GAP) {
            // 宿主自己停过：没法区分是谁卡住，重新计时。
            for watch in self.windows.values_mut() {
                watch.last_at = now;
            }
            self.first.restart_all(now);
            return Vec::new();
        }
        let mut reports = Vec::new();
        for (label, watch) in &mut self.windows {
            if watch.stalled {
                continue;
            }
            let Some(last) = watch.last().cloned() else {
                continue;
            };
            let silent_for = now.saturating_duration_since(watch.last_at);
            let limit = if last.visible {
                STALL_AFTER
            } else {
                HIDDEN_STALL_AFTER
            };
            if silent_for > limit {
                watch.stalled = true;
                reports.push(StallReport {
                    label: label.clone(),
                    silent_for,
                    last,
                    recent: watch
                        .recent
                        .iter()
                        .map(RendererHeartbeat::summary)
                        .collect(),
                });
            }
        }
        reports.sort_by(|a, b| a.label.cmp(&b.label));
        reports
    }
}

static MONITOR: Mutex<Option<HeartbeatMonitor>> = Mutex::new(None);
static WATCHDOG: Once = Once::new();

fn with_monitor<T>(f: impl FnOnce(&mut HeartbeatMonitor) -> T) -> T {
    let mut guard = MONITOR
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    f(guard.get_or_insert_with(HeartbeatMonitor::default))
}

/// 命令入口：记一次心跳；非工作区窗口忽略。第一次心跳时启动检查线程。
pub(crate) fn record_beat(label: &str, sample: RendererHeartbeat) {
    if !is_workspace_window(label) {
        return;
    }
    let summary = sample.summary();
    let outcome = with_monitor(|monitor| monitor.beat(label, sample, Instant::now()));
    report::log_beat(label, &summary, outcome);
    WATCHDOG.call_once(spawn_watchdog);
}

fn spawn_watchdog() {
    let spawned = std::thread::Builder::new()
        .name(PLUGIN_NAME.to_string())
        .spawn(|| loop {
            std::thread::sleep(TICK);
            let now = Instant::now();
            let (reports, missing) = with_monitor(|monitor| {
                let reports = monitor.tick(now);
                (reports, monitor.overdue_first_beats(now))
            });
            missing.iter().for_each(report::first_beat_missing);
            reports.iter().for_each(report::stall);
        });
    if let Err(error) = spawned {
        tracing::warn!(target: LOG_TARGET, %error, "spawn renderer heartbeat watchdog failed");
    }
}

/// 窗口销毁时忘掉该窗口；页面开始（重新）加载时换成等第一次心跳。
/// 页面一次心跳都没发出来也要能报，所以检查线程在页面开始加载时就启动。
pub(crate) fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new(PLUGIN_NAME)
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
                && is_workspace_window(webview.label())
            {
                with_monitor(|monitor| monitor.page_started(webview.label(), Instant::now()));
                WATCHDOG.call_once(spawn_watchdog);
            }
        })
        .on_event(|_app, event| {
            if let RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } = event
            {
                with_monitor(|monitor| monitor.forget(label));
            }
        })
        .build()
}

#[cfg(test)]
#[path = "renderer_heartbeat_tests.rs"]
mod tests;
