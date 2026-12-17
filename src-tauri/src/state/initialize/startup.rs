//! `AppState::initialize` 的分段计时与卡顿看门狗，以及启动后恢复插件常驻 Worker 的后台任务。
//!
//! Q-286：11-30 21:14 那次重启，进程起来 6 秒后到用户从托盘退出的 93 秒里一条日志都没有，
//! 分不清卡在初始化的哪一步。所以这里每一段都记耗时，并起一个看门狗线程：初始化超过
//! [`STALL_WARN_AFTER`] 还没结束，就每隔 [`STALL_CHECK_EVERY`] 打一条 warn，写明上一段做完的是哪一步。
//! 被卡住、被强杀的那一次也能留下证据。只记段名和毫秒数，不记路径、账号或任何用户数据。

use crate::plugin::manager::PluginManager;
use crate::plugin_worker::HostWorkerBroker;
use crate::storage::db::phase_timing::PhaseTimer;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

pub(super) const TIMING_KEY: &str = "startup.state_init";
/// 整个初始化达到这个耗时打 warn（平时 1 秒内做完）。
const SLOW_WARN: Duration = Duration::from_secs(3);
/// 看门狗：初始化超过这个时长还没结束就开始报。
const STALL_WARN_AFTER: Duration = Duration::from_secs(10);
const STALL_CHECK_EVERY: Duration = Duration::from_secs(10);
/// 还没做完任何一段时，看门狗报的「上一段」。
const PHASE_NONE: &str = "none";

pub(super) const PHASE_AUTH: &str = "auth";
pub(super) const PHASE_ACCOUNT_SCOPE: &str = "account_scope";
pub(super) const PHASE_USER_DB: &str = "user_db_create";
pub(super) const PHASE_LAYOUT: &str = "layout";
pub(super) const PHASE_LEGACY: &str = "legacy_migrate";
pub(super) const PHASE_USER_CONFIG: &str = "user_config";
pub(super) const PHASE_LAUNCH_RECORD: &str = "launch_record";
pub(super) const PHASE_FS_GUARD: &str = "fs_guard";
pub(super) const PHASE_CREDENTIAL_GC: &str = "credential_gc";
pub(super) const PHASE_PORTS: &str = "gateway_ports";
pub(super) const PHASE_SERVICES: &str = "services";
pub(super) const PHASE_MANAGE: &str = "manage";
pub(super) const PHASE_BACKGROUND: &str = "background_spawn";

/// 分段计时加看门狗。`finish` 或 drop（初始化中途 `?` 返回错误）时看门狗停下。
pub(super) struct InitWatch {
    timer: PhaseTimer,
    last_phase: Arc<Mutex<&'static str>>,
    done: Arc<AtomicBool>,
    watchdog: Option<std::thread::JoinHandle<()>>,
}

impl InitWatch {
    pub(super) fn start() -> Self {
        let last_phase = Arc::new(Mutex::new(PHASE_NONE));
        let done = Arc::new(AtomicBool::new(false));
        let watchdog = spawn_watchdog(last_phase.clone(), done.clone(), Instant::now());
        Self {
            timer: PhaseTimer::start(TIMING_KEY),
            last_phase,
            done,
            watchdog,
        }
    }

    pub(super) fn lap(&mut self, phase: &'static str) {
        self.timer.lap(phase);
        let last = &self.last_phase;
        *last.lock().unwrap_or_else(PoisonError::into_inner) = phase;
    }

    pub(super) fn finish(mut self) {
        self.stop();
        let timer = std::mem::replace(&mut self.timer, PhaseTimer::start(TIMING_KEY));
        timer.finish(SLOW_WARN);
    }

    fn stop(&mut self) {
        self.done.store(true, Ordering::SeqCst);
        if let Some(handle) = self.watchdog.take() {
            handle.thread().unpark();
        }
    }
}

impl Drop for InitWatch {
    fn drop(&mut self) {
        self.stop();
    }
}

/// 看门狗线程起不来时只记一条 warn，不影响启动。
fn spawn_watchdog(
    last_phase: Arc<Mutex<&'static str>>,
    done: Arc<AtomicBool>,
    started: Instant,
) -> Option<std::thread::JoinHandle<()>> {
    let spawned = std::thread::Builder::new()
        .name("state-init-watchdog".into())
        .spawn(move || watch(&last_phase, &done, started));
    match spawned {
        Ok(handle) => Some(handle),
        Err(error) => {
            tracing::warn!(%error, "state init watchdog not started");
            None
        }
    }
}

fn watch(last_phase: &Mutex<&'static str>, done: &AtomicBool, started: Instant) {
    let mut next_report = STALL_WARN_AFTER;
    loop {
        let elapsed = started.elapsed();
        if done.load(Ordering::SeqCst) {
            return;
        }
        if elapsed < next_report {
            std::thread::park_timeout(next_report - elapsed);
            continue;
        }
        let after = *last_phase.lock().unwrap_or_else(PoisonError::into_inner);
        tracing::warn!(
            key = TIMING_KEY,
            elapsed_ms = u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
            after_phase = after,
            "state init still running"
        );
        next_report = elapsed + STALL_CHECK_EVERY;
    }
}

/// `activation: on_startup` 不能只在用户点击「启用」那一刻生效。应用冷启动后异步恢复所有
/// enabled 插件的常驻 Worker；单个插件失败只记 degraded 日志，不能阻塞主窗口和其他插件恢复。
/// state 经宿主取（`crate::host::app_state`），两种构建都走这里。
pub(super) fn spawn_plugin_restore(
    plugin_manager: Arc<PluginManager>,
    worker_broker: Arc<HostWorkerBroker>,
) {
    crate::runtime::spawn_background(async move {
        let state = crate::host::app_state();
        crate::commands::plugins::sync_builtin_and_sweep_preview(state).await;
        let records = match plugin_manager.registry().list() {
            Ok(records) => records,
            Err(error) => {
                tracing::warn!(%error, "failed to enumerate enabled plugins at startup");
                return;
            }
        };
        for record in records
            .into_iter()
            .filter(|record| record.status == "enabled")
        {
            if let Err(error) = worker_broker
                .start_on_startup(&record.plugin_id, &record.version)
                .await
            {
                tracing::warn!(
                    plugin_id = %record.plugin_id,
                    plugin_version = %record.version,
                    %error,
                    "failed to restore plugin startup workers"
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn laps_are_recorded_in_order_and_watchdog_stops() {
        let mut watch = InitWatch::start();
        watch.lap(PHASE_AUTH);
        watch.lap(PHASE_ACCOUNT_SCOPE);
        assert_eq!(*watch.last_phase.lock().unwrap(), PHASE_ACCOUNT_SCOPE);
        let rendered = watch.timer.render();
        let auth = format!("{PHASE_AUTH}=");
        let scope = format!(" {PHASE_ACCOUNT_SCOPE}=");
        assert!(rendered.starts_with(&auth), "{rendered}");
        assert!(rendered.contains(&scope), "{rendered}");
        let done = watch.done.clone();
        watch.finish();
        assert!(done.load(Ordering::SeqCst));
    }

    #[test]
    fn dropping_without_finish_stops_the_watchdog() {
        let watch = InitWatch::start();
        let done = watch.done.clone();
        drop(watch);
        assert!(done.load(Ordering::SeqCst));
    }
}
