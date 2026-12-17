//! Host-owned recovery after the operating system wakes the application.
//!
//! Tauri's desktop `RunEvent::Resumed` is useful but is also emitted once during application
//! startup and is not delivered consistently by every desktop backend after system sleep.
//! We therefore combine it with a conservative clock-gap detector. Recovery is idempotent,
//! coalesced, and bound to the account that observed the wake signal.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use tokio::sync::RwLock;

use crate::plugin::manager::PluginManager;
use crate::plugin::workspace::PluginWorkspaceService;
use crate::plugin_scheduler::PluginScheduler;
use crate::plugin_worker::HostWorkerBroker;
use crate::sidecar_wake::{SidecarWake, WakeNotice};
use crate::state::AccountScope;

const CLOCK_CHECK_INTERVAL: Duration = Duration::from_secs(5);
const CLOCK_GAP_THRESHOLD: Duration = Duration::from_secs(20);
const SIGNAL_DEDUP_WINDOW: Duration = Duration::from_secs(2);

pub struct PluginResumeCoordinator {
    account_scope: Arc<AccountScope>,
    plugin_manager: Arc<PluginManager>,
    worker_broker: Arc<HostWorkerBroker>,
    workspace: Arc<PluginWorkspaceService>,
    scheduler: Arc<PluginScheduler>,
    events: Arc<crate::plugin_events::PluginEventService>,
    signal_gate: ResumeSignalGate,
    sidecar_wake: OnceLock<SidecarWake>,
}

struct ResumeSignalGate {
    saw_runtime_resume: AtomicBool,
    recovery_running: AtomicBool,
    last_signal: Mutex<Option<Instant>>,
}

impl ResumeSignalGate {
    fn new() -> Self {
        Self {
            saw_runtime_resume: AtomicBool::new(false),
            recovery_running: AtomicBool::new(false),
            last_signal: Mutex::new(None),
        }
    }

    fn accept_runtime_resume(&self) -> bool {
        self.saw_runtime_resume.swap(true, Ordering::AcqRel)
    }

    fn try_begin(&self, now: Instant) -> bool {
        if self.recovery_running.swap(true, Ordering::AcqRel) {
            return false;
        }
        if let Ok(mut last) = self.last_signal.lock() {
            if last.is_some_and(|value| now.saturating_duration_since(value) < SIGNAL_DEDUP_WINDOW)
            {
                self.finish();
                return false;
            }
            *last = Some(now);
        }
        true
    }

    fn finish(&self) {
        self.recovery_running.store(false, Ordering::Release);
    }
}

impl PluginResumeCoordinator {
    pub fn new(
        account_scope: Arc<AccountScope>,
        plugin_manager: Arc<PluginManager>,
        worker_broker: Arc<HostWorkerBroker>,
        workspace: Arc<PluginWorkspaceService>,
        scheduler: Arc<PluginScheduler>,
        events: Arc<crate::plugin_events::PluginEventService>,
    ) -> Arc<Self> {
        Arc::new(Self {
            account_scope,
            plugin_manager,
            worker_broker,
            workspace,
            scheduler,
            events,
            signal_gate: ResumeSignalGate::new(),
            sidecar_wake: OnceLock::new(),
        })
    }

    /// Tauri emits one synthetic `Resumed` while starting the event loop. Ignore that first
    /// event; subsequent events are real lifecycle transitions on backends that support them.
    pub fn on_runtime_resumed(self: &Arc<Self>) {
        if !self.signal_gate.accept_runtime_resume() {
            return;
        }
        self.request_recovery("runtime_resumed", Duration::ZERO);
    }

    /// Starts the cross-platform fallback detector. A long scheduling gap can also be caused by
    /// severe host load; running an extra idempotent recovery in that case is intentionally safe.
    /// The sidecar generation handle lets every recovery also tell the sidecar to drop stalled
    /// model streams.
    pub fn start_clock_monitor(self: Arc<Self>, sidecar_generation: Arc<RwLock<Option<u64>>>) {
        let _ = self.sidecar_wake.set(SidecarWake::new(sidecar_generation));
        crate::runtime::spawn_background(async move {
            let mut previous = SystemTime::now();
            loop {
                tokio::time::sleep(CLOCK_CHECK_INTERVAL).await;
                let now = SystemTime::now();
                let elapsed = now.duration_since(previous).unwrap_or_default();
                previous = now;
                if elapsed >= CLOCK_GAP_THRESHOLD {
                    self.request_recovery("clock_gap", elapsed);
                }
            }
        });
    }

    fn request_recovery(self: &Arc<Self>, source: &'static str, gap: Duration) {
        let now = Instant::now();
        if !self.signal_gate.try_begin(now) {
            return;
        }
        let coordinator = self.clone();
        crate::runtime::spawn_background(async move {
            let expected_user_hash = coordinator.account_scope.snapshot().user_hash;
            tracing::info!(
                event = "plugin_host_resume",
                source,
                user_hash = %expected_user_hash,
                "starting plugin host wake recovery"
            );
            // Before plugin recovery and its early returns: a terminal-only host without plugins
            // still needs stalled model streams dropped.
            if let Some(wake) = coordinator.sidecar_wake.get() {
                wake.notify(wake_notice(source, gap)).await;
            }
            coordinator.recover(&expected_user_hash).await;
            coordinator.signal_gate.finish();
        });
    }

    async fn recover(&self, expected_user_hash: &str) {
        if !self.scope_is_current(expected_user_hash) {
            return;
        }
        let (sessions, uploads) = self.workspace.prune_expired();
        if sessions != 0 || uploads != 0 {
            tracing::info!(
                expired_surfaces = sessions,
                expired_uploads = uploads,
                "pruned expired plugin resources after wake"
            );
        }

        let records = match self.plugin_manager.registry().list() {
            Ok(records) => records,
            Err(error) => {
                tracing::warn!(%error, "failed to enumerate plugins after wake");
                return;
            }
        };
        for record in records
            .into_iter()
            .filter(|record| record.status == "enabled")
        {
            if !self.scope_is_current(expected_user_hash) {
                return;
            }
            if let Err(error) = self
                .worker_broker
                .start_on_startup(&record.plugin_id, &record.version)
                .await
            {
                tracing::warn!(
                    plugin_id = %record.plugin_id,
                    plugin_version = %record.version,
                    %error,
                    "failed to restore plugin startup workers after wake"
                );
            }
        }

        if !self.scope_is_current(expected_user_hash) {
            return;
        }
        if let Err(error) = self.scheduler.on_resume(expected_user_hash).await {
            if error != "PLUGIN_RESUME_SCOPE_CHANGED" {
                tracing::warn!(%error, "failed to resume plugin schedules");
            }
        }
        if self.scope_is_current(expected_user_hash) {
            self.events.restart();
        }
    }

    fn scope_is_current(&self, expected_user_hash: &str) -> bool {
        self.account_scope.snapshot().user_hash == expected_user_hash
    }
}

fn wake_notice(source: &'static str, gap: Duration) -> WakeNotice {
    WakeNotice {
        source,
        gap_ms: u64::try_from(gap.as_millis()).unwrap_or(u64::MAX),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signal_gate_ignores_initial_runtime_event_and_coalesces_recovery() {
        let gate = ResumeSignalGate::new();
        assert!(!gate.accept_runtime_resume());
        assert!(gate.accept_runtime_resume());

        let started = Instant::now();
        assert!(gate.try_begin(started));
        assert!(!gate.try_begin(started + SIGNAL_DEDUP_WINDOW));
        gate.finish();
        assert!(!gate.try_begin(started + Duration::from_millis(500)));
        assert!(gate.try_begin(started + SIGNAL_DEDUP_WINDOW));
        gate.finish();
    }

    #[test]
    fn wake_notice_carries_source_and_gap_in_millis() {
        assert_eq!(
            wake_notice("clock_gap", Duration::from_secs(25)),
            WakeNotice {
                source: "clock_gap",
                gap_ms: 25_000,
            }
        );
    }
}
