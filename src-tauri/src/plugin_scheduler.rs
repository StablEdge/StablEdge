//! Host-authoritative scheduling for plugin Worker operations.
//!
//! Workers remain passive JSON-RPC peers. The Host persists trigger state, leases due work,
//! invokes the declared operation with an activation principal, and commits retry/cursor state.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::params;
use uuid::Uuid;

use crate::plugin::manifest::PluginManifest;
use crate::plugin_worker::types::{WorkerCaller, WorkerInvokeRequest, WorkerInvokeResult};
use crate::plugin_worker::HostWorkerBroker;
use crate::state::AccountScope;
use crate::storage::db::user_schema::open_user_db;

mod execution;
mod manifest_sync;
mod schedule_store;
mod worker_api;
use execution::{next_run_after_success, schedule_input, schedule_policy, worker_output};
#[cfg(test)]
use manifest_sync::reconcile_manifest;
pub use manifest_sync::reconcile_plugin;
pub use worker_api::{pause_from_worker, remove_from_worker, upsert_from_worker};

const TICK_SECONDS: u64 = 15;
const RECONCILE_SECONDS: u64 = 60;
const LEASE_SECONDS: i64 = 5 * 60;
const MAX_DUE_PER_TICK: u32 = 16;
const MAX_INPUT_BYTES: usize = 64 * 1024;
const MAX_CURSOR_BYTES: usize = 1024 * 1024;
const MAX_NEXT_RUN_AHEAD_SECONDS: i64 = 365 * 24 * 60 * 60;

pub struct PluginScheduler {
    account_scope: Arc<AccountScope>,
    worker_broker: Arc<HostWorkerBroker>,
    lease_owner: String,
    paused: AtomicBool,
    generation: AtomicU64,
}

#[derive(Debug, Clone)]
struct DueSchedule {
    scope_user_hash: String,
    plugin_id: String,
    plugin_version: String,
    worker_id: String,
    trigger_id: String,
    kind: String,
    operation: String,
    interval_seconds: Option<i64>,
    catch_up: String,
    input_json: String,
    cursor_json: String,
    scheduled_at: i64,
    failure_count: u32,
    scheduler_generation: u64,
}

impl PluginScheduler {
    pub fn new(
        account_scope: Arc<AccountScope>,
        worker_broker: Arc<HostWorkerBroker>,
    ) -> Arc<Self> {
        Arc::new(Self {
            account_scope,
            worker_broker,
            lease_owner: Uuid::new_v4().to_string(),
            paused: AtomicBool::new(false),
            generation: AtomicU64::new(0),
        })
    }

    pub fn start(self: Arc<Self>) {
        crate::runtime::spawn_background(async move {
            if let Err(error) = self.reconcile(true) {
                tracing::warn!(%error, "failed to reconcile plugin schedules at startup");
            }
            self.tick().await;
            let mut tick = tokio::time::interval(Duration::from_secs(TICK_SECONDS));
            let mut last_reconcile = std::time::Instant::now();
            loop {
                tick.tick().await;
                if self.paused.load(Ordering::Acquire) {
                    continue;
                }
                if last_reconcile.elapsed() >= Duration::from_secs(RECONCILE_SECONDS) {
                    if let Err(error) = self.reconcile(false) {
                        tracing::warn!(%error, "failed to reconcile plugin schedules");
                    }
                    last_reconcile = std::time::Instant::now();
                }
                self.tick().await;
            }
        });
    }

    /// Prompt the scheduler after an explicit user action instead of waiting for the next
    /// periodic tick. Leasing remains authoritative, so duplicate wakeups are harmless.
    pub fn wake(self: &Arc<Self>) {
        if self.paused.load(Ordering::Acquire) {
            return;
        }
        let scheduler = self.clone();
        crate::runtime::spawn_background(async move {
            scheduler.tick().await;
        });
    }

    /// Stop leasing immediately, invalidate in-flight executions, and release this
    /// scheduler instance's leases in the old account database.
    pub fn pause_and_release(&self) -> Result<(), String> {
        self.paused.store(true, Ordering::Release);
        self.generation.fetch_add(1, Ordering::AcqRel);
        let scope = self.account_scope.snapshot();
        let conn = open_user_db(&scope.user_root).map_err(|error| error.to_string())?;
        conn.execute(
            "UPDATE plugin_schedule SET lease_owner=NULL, lease_expires_at=NULL \
             WHERE lease_owner=?1",
            [&self.lease_owner],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn resume(self: &Arc<Self>) -> Result<(), String> {
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.reconcile(false)?;
        self.paused.store(false, Ordering::Release);
        self.wake();
        Ok(())
    }

    fn reconcile(&self, app_startup: bool) -> Result<(), String> {
        let root = self.account_scope.snapshot().user_root;
        let conn = open_user_db(&root).map_err(|error| error.to_string())?;
        let manifests = schedule_store::enabled_manifests(&conn)
            .map_err(|error| error.to_string())?
            .iter()
            .map(|raw| serde_json::from_str::<PluginManifest>(raw))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        let now = chrono::Utc::now().timestamp();
        schedule_store::reconcile_manifests(&conn, &manifests, now, app_startup)
            .map_err(|error| error.to_string())
    }

    async fn tick(self: &Arc<Self>) {
        let due = match self.lease_due() {
            Ok(due) => due,
            Err(error) => {
                tracing::warn!(%error, "failed to lease due plugin schedules");
                return;
            }
        };
        for schedule in due {
            let scheduler = self.clone();
            crate::runtime::spawn_background(async move {
                scheduler.execute(schedule).await;
            });
        }
    }

    /// Reconcile persisted declarations, apply resume/catch-up semantics, then dispatch due work.
    ///
    /// `expected_user_hash` binds the whole wake cycle to the account that observed the event.
    /// An account switch in the middle of recovery must never lease work from the new account.
    pub async fn on_resume(self: &Arc<Self>, expected_user_hash: &str) -> Result<(), String> {
        if self.account_scope.snapshot().user_hash != expected_user_hash {
            return Err("PLUGIN_RESUME_SCOPE_CHANGED".to_owned());
        }
        self.reconcile(false)?;
        self.prepare_resume(expected_user_hash)?;
        if self.account_scope.snapshot().user_hash != expected_user_hash {
            return Err("PLUGIN_RESUME_SCOPE_CHANGED".to_owned());
        }
        self.tick().await;
        Ok(())
    }

    fn prepare_resume(&self, expected_user_hash: &str) -> Result<(), String> {
        let scope = self.account_scope.snapshot();
        if scope.user_hash != expected_user_hash {
            return Err("PLUGIN_RESUME_SCOPE_CHANGED".to_owned());
        }
        let conn = open_user_db(&scope.user_root).map_err(|error| error.to_string())?;
        let now = chrono::Utc::now().timestamp();
        schedule_store::prepare_resume(&conn, now)
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    fn lease_due(&self) -> Result<Vec<DueSchedule>, String> {
        if self.paused.load(Ordering::Acquire) {
            return Ok(Vec::new());
        }
        let scheduler_generation = self.generation.load(Ordering::Acquire);
        let scope = self.account_scope.snapshot();
        let conn = open_user_db(&scope.user_root).map_err(|error| error.to_string())?;
        let now = chrono::Utc::now().timestamp();
        let candidates =
            schedule_store::due_candidates(&conn, &scope.user_hash, scheduler_generation, now)
                .map_err(|error| error.to_string())?;
        schedule_store::lease_candidates(&conn, &candidates, &self.lease_owner, now)
            .map_err(|error| error.to_string())
    }

    async fn execute(&self, schedule: DueSchedule) {
        if self.paused.load(Ordering::Acquire)
            || schedule.scheduler_generation != self.generation.load(Ordering::Acquire)
        {
            return;
        }
        let scope = self.account_scope.snapshot();
        if !schedule_belongs_to_scope(&schedule, &scope.user_hash) {
            tracing::info!(
                plugin_id = %schedule.plugin_id,
                trigger_id = %schedule.trigger_id,
                "discarding plugin schedule leased before account switch"
            );
            return;
        }
        let policy = match schedule_policy(&scope.user_root, &schedule) {
            Ok(policy) => policy,
            Err(error) => {
                self.finish_failure(&schedule, &error);
                return;
            }
        };
        let params = schedule_input(&schedule);
        let request = WorkerInvokeRequest {
            client_request_id: Some(format!(
                "schedule:{}:{}:{}",
                schedule.plugin_id,
                schedule.trigger_id,
                Uuid::new_v4()
            )),
            caller: WorkerCaller {
                plugin_id: schedule.plugin_id.clone(),
                plugin_version: schedule.plugin_version.clone(),
                worker_id: schedule.worker_id.clone(),
                worker_instance_id: format!(
                    "schedule:{}:{}",
                    schedule.plugin_id, schedule.trigger_id
                ),
                workspace_id: None,
                workspace_instance_id: None,
                snapshot_version: None,
                skill_name: None,
                thread_id: None,
                stream_id: None,
                user_id: Some(scope.user_id),
                origin: crate::plugin_worker::types::WorkerCallerOrigin::Trigger,
            },
            service_id: None,
            method: schedule.operation.clone(),
            params_json: params.to_string(),
            policy,
            timeout_ms: Some(120_000),
        };
        match self.worker_broker.invoke(request).await {
            Ok(result) => self.finish_success(&schedule, &result),
            Err(error) => self.finish_failure(&schedule, &error),
        }
    }

    fn finish_success(&self, schedule: &DueSchedule, result: &WorkerInvokeResult) {
        let root = self.account_scope.user_root();
        let Ok(conn) = open_user_db(&root) else {
            return;
        };
        let now = chrono::Utc::now().timestamp();
        let output = worker_output(&result.result_json);
        let next_run_at = next_run_after_success(schedule, output.as_ref(), now);
        let cursor = output
            .as_ref()
            .and_then(|value| value.get("next_cursor").or_else(|| value.get("cursor")))
            .and_then(|value| serde_json::to_string(value).ok())
            .filter(|value| value.len() <= MAX_CURSOR_BYTES)
            .unwrap_or_else(|| schedule.cursor_json.clone());
        if let Err(error) = conn.execute(
            "UPDATE plugin_schedule
             SET cursor_json=?4, next_run_at=?5, last_run_at=?3,
                 lease_owner=NULL, lease_expires_at=NULL,
                 failure_count=0, backoff_until=NULL, last_error_code=NULL, updated_at=?3
             WHERE plugin_id=?1 AND trigger_id=?2 AND lease_owner=?6",
            params![
                schedule.plugin_id,
                schedule.trigger_id,
                now,
                cursor,
                next_run_at,
                self.lease_owner,
            ],
        ) {
            tracing::warn!(
                plugin_id = %schedule.plugin_id,
                trigger_id = %schedule.trigger_id,
                %error,
                "failed to commit plugin schedule success"
            );
        }
    }

    fn finish_failure(&self, schedule: &DueSchedule, error: &str) {
        let root = self.account_scope.user_root();
        let Ok(conn) = open_user_db(&root) else {
            return;
        };
        let now = chrono::Utc::now().timestamp();
        let failure_count = schedule.failure_count.saturating_add(1);
        let exponent = failure_count.saturating_sub(1).min(6);
        let backoff_seconds = (60_i64 * (1_i64 << exponent)).min(60 * 60);
        let error_code = error.split(':').next().unwrap_or(error);
        if let Err(db_error) = conn.execute(
            "UPDATE plugin_schedule
             SET next_run_at=?4, lease_owner=NULL, lease_expires_at=NULL,
                 failure_count=?3, backoff_until=?4, last_error_code=?5, updated_at=?2
             WHERE plugin_id=?1 AND trigger_id=?6 AND lease_owner=?7",
            params![
                schedule.plugin_id,
                now,
                failure_count,
                now + backoff_seconds,
                error_code,
                schedule.trigger_id,
                self.lease_owner,
            ],
        ) {
            tracing::warn!(
                plugin_id = %schedule.plugin_id,
                trigger_id = %schedule.trigger_id,
                error = %db_error,
                "failed to commit plugin schedule failure"
            );
        }
    }
}

fn schedule_belongs_to_scope(schedule: &DueSchedule, user_hash: &str) -> bool {
    schedule.scope_user_hash == user_hash
}

fn prepare_schedules_for_resume(conn: &rusqlite::Connection, now: i64) -> rusqlite::Result<usize> {
    // `skip` means a missed interval is not replayed after sleep. `once` stays overdue and is
    // leased once by the normal scheduler tick below.
    conn.execute(
        "UPDATE plugin_schedule
         SET next_run_at=?1 + interval_seconds, updated_at=?1
         WHERE kind='interval' AND catch_up='skip'
           AND enabled=1 AND paused=0
           AND interval_seconds IS NOT NULL
           AND next_run_at IS NOT NULL AND next_run_at<?1",
        [now],
    )?;
    conn.execute(
        "UPDATE plugin_schedule
         SET next_run_at=?1, updated_at=?1
         WHERE kind='resume' AND enabled=1 AND paused=0
           AND (lease_expires_at IS NULL OR lease_expires_at<=?1)",
        [now],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    pub(super) fn schedule_fixture() -> (tempfile::TempDir, WorkerCaller) {
        let root = tempfile::tempdir().expect("root");
        let conn = open_user_db(root.path()).expect("db");
        let manifest = json!({
            "schema_version": 3,
            "plugin_id": "example.plugin",
            "name": "Example",
            "version": "1.0.0",
            "minimum_app_version": "0.4.0",
            "contributions": {},
            "workers": [{
                "id": "sync",
                "entrypoint": "payload/worker/sync.mjs",
                "protocol_version": "2.0",
                "isolation": "sandboxed_plugin",
                "activation": "on_startup",
                "resource_limits": {
                    "memory_mb": 128,
                    "cpu_percent": 20,
                    "max_inflight": 1
                }
            }],
            "triggers": [{
                "id": "sync-docs",
                "kind": "interval",
                "worker": "sync",
                "operation": "docs.sync",
                "minimum_interval_seconds": 900,
                "default_enabled": false,
                "catch_up": "once"
            }],
            "requested_permissions": [],
            "required_services": [],
            "platforms": ["windows-x86_64"],
            "files": {},
            "publisher": "Test"
        });
        conn.execute(
            "INSERT INTO plugin_registry (
                 plugin_id, version, source, status, manifest_json, package_hash,
                 signature, permissions_json, installed_at, updated_at
             ) VALUES (?1, ?2, 'test', 'enabled', ?3, '', '', '[]', 1, 1)",
            params!["example.plugin", "1.0.0", manifest.to_string()],
        )
        .expect("registry");
        (
            root,
            WorkerCaller {
                plugin_id: "example.plugin".to_owned(),
                plugin_version: "1.0.0".to_owned(),
                worker_id: "sync".to_owned(),
                worker_instance_id: "activation:example.plugin".to_owned(),
                workspace_id: None,
                workspace_instance_id: None,
                snapshot_version: None,
                skill_name: Some("plugin.example.plugin".to_owned()),
                thread_id: None,
                stream_id: None,
                user_id: Some("test-user".to_owned()),
                origin: crate::plugin_worker::types::WorkerCallerOrigin::Trigger,
            },
        )
    }

    #[test]
    fn success_hints_respect_declared_minimum() {
        let schedule = DueSchedule {
            scope_user_hash: "test-user".to_owned(),
            plugin_id: "example.plugin".to_owned(),
            plugin_version: "1.0.0".to_owned(),
            worker_id: "sync".to_owned(),
            trigger_id: "sync-docs".to_owned(),
            kind: "interval".to_owned(),
            operation: "docs.sync".to_owned(),
            interval_seconds: Some(900),
            catch_up: "once".to_owned(),
            input_json: "{}".to_owned(),
            cursor_json: "null".to_owned(),
            scheduled_at: 100,
            failure_count: 0,
            scheduler_generation: 0,
        };
        assert_eq!(
            next_run_after_success(
                &schedule,
                Some(&json!({ "next_run_in_seconds": 10 })),
                1_000,
            ),
            Some(1_900)
        );
        assert_eq!(
            next_run_after_success(&schedule, Some(&json!({ "next_run_at": 1_100 })), 1_000),
            Some(1_900)
        );
    }

    #[test]
    fn schedule_input_keeps_cursor_out_of_model_context() {
        let schedule = DueSchedule {
            scope_user_hash: "test-user".to_owned(),
            plugin_id: "example.plugin".to_owned(),
            plugin_version: "1.0.0".to_owned(),
            worker_id: "sync".to_owned(),
            trigger_id: "sync-docs".to_owned(),
            kind: "interval".to_owned(),
            operation: "docs.sync".to_owned(),
            interval_seconds: Some(900),
            catch_up: "once".to_owned(),
            input_json: r#"{"scope":"calendar"}"#.to_owned(),
            cursor_json: r#"{"page":"next"}"#.to_owned(),
            scheduled_at: 100,
            failure_count: 0,
            scheduler_generation: 0,
        };
        let input = schedule_input(&schedule);
        assert_eq!(input["scope"], "calendar");
        assert_eq!(input["_trigger"]["cursor"]["page"], "next");
        assert!(schedule_belongs_to_scope(&schedule, "test-user"));
        assert!(!schedule_belongs_to_scope(&schedule, "other-user"));
    }

    #[test]
    fn worker_can_manage_only_declared_schedule_with_minimum_interval() {
        let (root, caller) = schedule_fixture();
        let too_fast = upsert_from_worker(
            root.path(),
            &caller,
            &json!({ "trigger_id": "sync-docs", "interval_seconds": 60 }),
        );
        assert_eq!(
            too_fast.expect_err("must reject fast interval"),
            "PLUGIN_SCHEDULE_INTERVAL_INVALID"
        );

        let state = upsert_from_worker(
            root.path(),
            &caller,
            &json!({
                "trigger_id": "sync-docs",
                "interval_seconds": 1800, "enabled": true,
                "input": { "scope": "docs" },
                "cursor": { "page": "next" }
            }),
        )
        .expect("upsert");
        assert_eq!(state["enabled"], true);
        assert_eq!(state["interval_seconds"], 1800);

        upsert_from_worker(
            root.path(),
            &caller,
            &json!({ "trigger_id": "sync-docs", "interval_seconds": 3600 }),
        )
        .expect("update interval");
        let conn = open_user_db(root.path()).expect("db");
        let payloads: (String, String) = conn
            .query_row(
                "SELECT input_json, cursor_json FROM plugin_schedule
                 WHERE plugin_id='example.plugin' AND trigger_id='sync-docs'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("payloads");
        assert_eq!(payloads.0, r#"{"scope":"docs"}"#);
        assert_eq!(payloads.1, r#"{"page":"next"}"#);

        let paused = pause_from_worker(
            root.path(),
            &caller,
            &json!({ "trigger_id": "sync-docs", "paused": true }),
        )
        .expect("pause");
        assert_eq!(paused["paused"], true);

        let removed =
            remove_from_worker(root.path(), &caller, &json!({ "trigger_id": "sync-docs" }))
                .expect("remove");
        assert_eq!(removed["removed"], true);
    }

    #[test]
    fn unchanged_manifest_reconcile_does_not_rewrite_schedule() {
        let (root, _) = schedule_fixture();
        let conn = open_user_db(root.path()).expect("db");
        let raw: String = conn
            .query_row(
                "SELECT manifest_json FROM plugin_registry WHERE plugin_id='example.plugin'",
                [],
                |row| row.get(0),
            )
            .expect("manifest");
        let mut manifest: PluginManifest = serde_json::from_str(&raw).expect("parse");
        let updated_at = || {
            conn.query_row(
                "SELECT updated_at FROM plugin_schedule
                 WHERE plugin_id='example.plugin' AND trigger_id='sync-docs'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("updated_at")
        };
        reconcile_manifest(&conn, &manifest, 1_000, false).expect("first");
        reconcile_manifest(&conn, &manifest, 2_000, false).expect("unchanged");
        assert_eq!(updated_at(), 1_000);

        manifest.triggers[0].minimum_interval_seconds = Some(1_800);
        reconcile_manifest(&conn, &manifest, 3_000, false).expect("changed");
        assert_eq!(updated_at(), 3_000);
    }

    #[test]
    fn management_reconcile_materializes_declared_schedule_immediately() {
        let (root, _) = schedule_fixture();
        reconcile_plugin(root.path(), "example.plugin").expect("reconcile");
        let conn = open_user_db(root.path()).expect("db");
        let state: (i64, Option<i64>) = conn
            .query_row(
                "SELECT enabled, next_run_at FROM plugin_schedule
                 WHERE plugin_id='example.plugin' AND trigger_id='sync-docs'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("schedule");
        assert_eq!(state, (0, None));
    }

    #[test]
    fn resume_schedules_authorized_trigger_and_applies_interval_catch_up() {
        let (root, _) = schedule_fixture();
        let conn = open_user_db(root.path()).expect("db");
        let insert = |trigger_id: &str,
                      kind: &str,
                      interval: Option<i64>,
                      catch_up: &str,
                      enabled: i64,
                      next_run_at: Option<i64>| {
            conn.execute(
                "INSERT INTO plugin_schedule (
                     plugin_id, plugin_version, worker_id, trigger_id, kind, operation,
                     interval_seconds, catch_up, enabled, paused, input_json, cursor_json,
                     next_run_at, created_at, updated_at
                 ) VALUES (
                     'example.plugin', '1.0.0', 'sync', ?1, ?2, 'docs.sync',
                     ?3, ?4, ?5, 0, '{}', 'null', ?6, 1, 1
                 )",
                params![trigger_id, kind, interval, catch_up, enabled, next_run_at],
            )
            .expect("insert schedule");
        };
        insert("interval-skip", "interval", Some(900), "skip", 1, Some(100));
        insert("interval-once", "interval", Some(900), "once", 1, Some(100));
        insert("resume-enabled", "resume", None, "once", 1, None);
        insert("resume-disabled", "resume", None, "once", 0, None);

        assert_eq!(
            prepare_schedules_for_resume(&conn, 10_000).expect("prepare"),
            1
        );
        let next = |trigger_id: &str| {
            conn.query_row(
                "SELECT next_run_at FROM plugin_schedule
                 WHERE plugin_id='example.plugin' AND trigger_id=?1",
                [trigger_id],
                |row| row.get::<_, Option<i64>>(0),
            )
            .expect("next run")
        };
        assert_eq!(next("interval-skip"), Some(10_900));
        assert_eq!(next("interval-once"), Some(100));
        assert_eq!(next("resume-enabled"), Some(10_000));
        assert_eq!(next("resume-disabled"), None);
    }
}
