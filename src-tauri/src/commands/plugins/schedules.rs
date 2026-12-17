use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use specta::Type;
use tauri::State;

use crate::commands::error::{CommandResult, SerializableError};
use crate::commands::scope_guard::account_write_guard;
use crate::plugin::manifest::{PluginManifest, PluginTriggerKind, PluginTriggerManifest};
use crate::state::{AccountScopeToken, AppState};
use crate::storage::db::user_schema::open_user_db;

#[derive(Debug, Clone, Serialize, Type)]
pub struct PluginScheduleStatus {
    pub trigger_id: String,
    pub worker_id: String,
    pub kind: String,
    pub operation: String,
    pub interval_seconds: Option<i64>,
    pub catch_up: String,
    pub enabled: bool,
    pub paused: bool,
    pub next_run_at: Option<i64>,
    pub last_run_at: Option<i64>,
    pub failure_count: u32,
    pub backoff_until: Option<i64>,
    pub last_error_code: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_schedule_list(
    state: State<'_, AppState>,
    plugin_id: String,
) -> CommandResult<Vec<PluginScheduleStatus>> {
    let scope = state.account_scope_snapshot();
    reconcile(&scope.user_root, &plugin_id)?;
    let conn = open_user_db(&scope.user_root).map_err(schedule_db_error)?;
    ensure_plugin_exists(&conn, &plugin_id)?;
    let mut statement = conn
        .prepare(
            "SELECT trigger_id, worker_id, kind, operation, interval_seconds, catch_up,
                    enabled, paused, next_run_at, last_run_at, failure_count,
                    backoff_until, last_error_code
             FROM plugin_schedule WHERE plugin_id=?1 ORDER BY created_at, trigger_id",
        )
        .map_err(schedule_db_error)?;
    let schedules = statement
        .query_map([plugin_id], |row| {
            Ok(PluginScheduleStatus {
                trigger_id: row.get(0)?,
                worker_id: row.get(1)?,
                kind: row.get(2)?,
                operation: row.get(3)?,
                interval_seconds: row.get(4)?,
                catch_up: row.get(5)?,
                enabled: row.get::<_, i64>(6)? != 0,
                paused: row.get::<_, i64>(7)? != 0,
                next_run_at: row.get(8)?,
                last_run_at: row.get(9)?,
                failure_count: row.get(10)?,
                backoff_until: row.get(11)?,
                last_error_code: row.get(12)?,
            })
        })
        .map_err(schedule_db_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(schedule_db_error)?;
    Ok(schedules)
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_schedule_set_enabled(
    state: State<'_, AppState>,
    plugin_id: String,
    trigger_id: String,
    enabled: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_schedule_set_enabled").await?;
    let scope = state.account_scope_snapshot();
    reconcile(&scope.user_root, &plugin_id)?;
    let conn = open_user_db(&scope.user_root).map_err(schedule_db_error)?;
    let trigger = declared_trigger(&conn, &plugin_id, &trigger_id)?;
    let interval_seconds: Option<i64> = conn
        .query_row(
            "SELECT interval_seconds FROM plugin_schedule
             WHERE plugin_id=?1 AND trigger_id=?2",
            params![plugin_id, trigger_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(schedule_db_error)?
        .ok_or_else(schedule_not_found)?;
    let now = chrono::Utc::now().timestamp();
    let next_run_at = enabled
        .then(|| initial_next_run(&trigger, interval_seconds, now))
        .flatten();
    let changed = conn
        .execute(
            "UPDATE plugin_schedule
             SET enabled=?3, paused=0, next_run_at=?4,
                 lease_owner=NULL, lease_expires_at=NULL,
                 backoff_until=NULL, updated_at=?5
             WHERE plugin_id=?1 AND trigger_id=?2",
            params![plugin_id, trigger_id, enabled as i64, next_run_at, now],
        )
        .map_err(schedule_db_error)?;
    ensure_changed(changed)?;
    state.plugin_scheduler.wake();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_schedule_set_paused(
    state: State<'_, AppState>,
    plugin_id: String,
    trigger_id: String,
    paused: bool,
    scope_token: AccountScopeToken,
) -> CommandResult<()> {
    let _scope_guard =
        account_write_guard(&state, &scope_token, "plugin_schedule_set_paused").await?;
    let scope = state.account_scope_snapshot();
    reconcile(&scope.user_root, &plugin_id)?;
    let conn = open_user_db(&scope.user_root).map_err(schedule_db_error)?;
    let trigger = declared_trigger(&conn, &plugin_id, &trigger_id)?;
    let (enabled, interval_seconds): (bool, Option<i64>) = conn
        .query_row(
            "SELECT enabled, interval_seconds FROM plugin_schedule
             WHERE plugin_id=?1 AND trigger_id=?2",
            params![plugin_id, trigger_id],
            |row| Ok((row.get::<_, i64>(0)? != 0, row.get(1)?)),
        )
        .optional()
        .map_err(schedule_db_error)?
        .ok_or_else(schedule_not_found)?;
    if !enabled {
        return Err(SerializableError::new(
            "PLUGIN_SCHEDULE_DISABLED",
            "disabled schedule cannot be paused or resumed",
        ));
    }
    let now = chrono::Utc::now().timestamp();
    let next_run_at = (!paused)
        .then(|| initial_next_run(&trigger, interval_seconds, now))
        .flatten();
    let changed = conn
        .execute(
            "UPDATE plugin_schedule
             SET paused=?3, next_run_at=?4,
                 lease_owner=NULL, lease_expires_at=NULL, updated_at=?5
             WHERE plugin_id=?1 AND trigger_id=?2 AND enabled=1",
            params![plugin_id, trigger_id, paused as i64, next_run_at, now],
        )
        .map_err(schedule_db_error)?;
    ensure_changed(changed)?;
    state.plugin_scheduler.wake();
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_schedule_retry(
    state: State<'_, AppState>,
    plugin_id: String,
    trigger_id: String,
) -> CommandResult<()> {
    let scope = state.account_scope_snapshot();
    reconcile(&scope.user_root, &plugin_id)?;
    let conn = open_user_db(&scope.user_root).map_err(schedule_db_error)?;
    let _ = declared_trigger(&conn, &plugin_id, &trigger_id)?;
    let now = chrono::Utc::now().timestamp();
    let changed = conn
        .execute(
            "UPDATE plugin_schedule
             SET next_run_at=?3, backoff_until=NULL, last_error_code=NULL,
                 lease_owner=NULL, lease_expires_at=NULL, updated_at=?3
             WHERE plugin_id=?1 AND trigger_id=?2 AND enabled=1 AND paused=0",
            params![plugin_id, trigger_id, now],
        )
        .map_err(schedule_db_error)?;
    ensure_changed(changed)?;
    state.plugin_scheduler.wake();
    Ok(())
}

fn declared_trigger(
    conn: &rusqlite::Connection,
    plugin_id: &str,
    trigger_id: &str,
) -> CommandResult<PluginTriggerManifest> {
    let raw: String = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry
             WHERE plugin_id=?1 AND status!='uninstalled'",
            [plugin_id],
            |row| row.get(0),
        )
        .map_err(|_| schedule_not_found())?;
    let manifest: PluginManifest = serde_json::from_str(&raw).map_err(|_| {
        SerializableError::new(
            "PLUGIN_SCHEDULE_MANIFEST_INVALID",
            "plugin manifest is invalid",
        )
    })?;
    manifest
        .triggers
        .into_iter()
        .find(|trigger| trigger.id == trigger_id)
        .ok_or_else(schedule_not_found)
}

fn ensure_plugin_exists(conn: &rusqlite::Connection, plugin_id: &str) -> CommandResult<()> {
    let exists: bool = conn
        .query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM plugin_registry
                 WHERE plugin_id=?1 AND status!='uninstalled'
             )",
            [plugin_id],
            |row| row.get(0),
        )
        .map_err(schedule_db_error)?;
    if exists {
        Ok(())
    } else {
        Err(schedule_not_found())
    }
}

fn initial_next_run(
    trigger: &PluginTriggerManifest,
    interval_seconds: Option<i64>,
    now: i64,
) -> Option<i64> {
    match trigger.kind {
        PluginTriggerKind::Interval => interval_seconds
            .or_else(|| trigger.minimum_interval_seconds.map(|value| value as i64))
            .map(|seconds| now + seconds),
        PluginTriggerKind::Startup => Some(now),
        PluginTriggerKind::Resume => None,
    }
}

fn ensure_changed(changed: usize) -> CommandResult<()> {
    if changed == 1 {
        Ok(())
    } else {
        Err(schedule_not_found())
    }
}

fn schedule_not_found() -> SerializableError {
    SerializableError::new(
        "PLUGIN_SCHEDULE_NOT_FOUND",
        "plugin background task was not found",
    )
}

fn schedule_db_error(_: rusqlite::Error) -> SerializableError {
    SerializableError::retryable(
        "PLUGIN_SCHEDULE_DB",
        "plugin background task storage is unavailable",
    )
}

fn reconcile(user_root: &std::path::Path, plugin_id: &str) -> CommandResult<()> {
    crate::plugin_scheduler::reconcile_plugin(user_root, plugin_id).map_err(|error| {
        if error == "PLUGIN_SCHEDULE_NOT_FOUND" {
            schedule_not_found()
        } else {
            SerializableError::retryable(
                "PLUGIN_SCHEDULE_RECONCILE_FAILED",
                "plugin background tasks could not be reconciled",
            )
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn trigger(kind: &str, minimum_interval_seconds: Option<u64>) -> PluginTriggerManifest {
        let manifest: PluginManifest = serde_json::from_value(json!({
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
                "kind": kind,
                "worker": "sync",
                "operation": "docs.sync",
                "minimum_interval_seconds": minimum_interval_seconds,
                "default_enabled": true,
                "catch_up": "once"
            }],
            "requested_permissions": [],
            "required_services": [],
            "platforms": ["windows-x86_64"],
            "files": {},
            "publisher": "Test"
        }))
        .expect("manifest");
        manifest.triggers.into_iter().next().expect("trigger")
    }

    #[test]
    fn reenable_preserves_user_selected_interval() {
        let interval = trigger("interval", Some(900));
        assert_eq!(
            initial_next_run(&interval, Some(1_800), 10_000),
            Some(11_800)
        );
        assert_eq!(initial_next_run(&interval, None, 10_000), Some(10_900));
    }

    #[test]
    fn lifecycle_tasks_wait_for_their_matching_event() {
        assert_eq!(
            initial_next_run(&trigger("startup", None), None, 10_000),
            Some(10_000)
        );
        assert_eq!(
            initial_next_run(&trigger("resume", None), None, 10_000),
            None
        );
    }
}
