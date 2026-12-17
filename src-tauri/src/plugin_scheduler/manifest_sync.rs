//! manifest 触发器声明 → `plugin_schedule` 行的物化，以及触发器枚举的持久化取值。

use rusqlite::params;

use crate::plugin::manifest::{
    PluginManifest, PluginTriggerCatchUp, PluginTriggerKind, PluginTriggerManifest,
};
use crate::storage::db::user_schema::open_user_db;

pub(super) fn trigger_kind(kind: PluginTriggerKind) -> &'static str {
    match kind {
        PluginTriggerKind::Interval => "interval",
        PluginTriggerKind::Startup => "startup",
        PluginTriggerKind::Resume => "resume",
    }
}

pub(super) fn trigger_catch_up(catch_up: PluginTriggerCatchUp) -> &'static str {
    match catch_up {
        PluginTriggerCatchUp::Skip => "skip",
        PluginTriggerCatchUp::Once => "once",
    }
}

pub(super) fn reconcile_manifest(
    conn: &rusqlite::Connection,
    manifest: &PluginManifest,
    now: i64,
    app_startup: bool,
) -> rusqlite::Result<()> {
    let declared = manifest
        .triggers
        .iter()
        .map(|trigger| trigger.id.as_str())
        .collect::<std::collections::HashSet<_>>();
    let existing = {
        let mut statement =
            conn.prepare("SELECT trigger_id FROM plugin_schedule WHERE plugin_id=?1")?;
        let rows = statement
            .query_map([&manifest.plugin_id], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows
    };
    for trigger_id in existing {
        if !declared.contains(trigger_id.as_str()) {
            conn.execute(
                "UPDATE plugin_schedule
                 SET enabled=0, paused=1, next_run_at=NULL,
                     lease_owner=NULL, lease_expires_at=NULL, updated_at=?3
                 WHERE plugin_id=?1 AND trigger_id=?2",
                params![manifest.plugin_id, trigger_id, now],
            )?;
        }
    }
    for trigger in &manifest.triggers {
        let minimum = trigger.minimum_interval_seconds.map(|value| value as i64);
        let initial_next = initial_next_run(trigger, now);
        // 周期 reconcile 每 60 秒跑一次；声明没变时 WHERE 让 upsert 什么都不写。interval 的
        // 判定与下面 CASE 的取值一一对应：只有 NULL 翻转或声明的最小间隔变大才会改值。
        conn.execute(
            "INSERT INTO plugin_schedule (
                 plugin_id, plugin_version, worker_id, trigger_id, kind, operation,
                 interval_seconds, catch_up, enabled, paused, input_json, cursor_json,
                 next_run_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, '{}', 'null', ?10, ?11, ?11)
             ON CONFLICT(plugin_id, trigger_id) DO UPDATE SET
                 plugin_version=excluded.plugin_version,
                 worker_id=excluded.worker_id,
                 kind=excluded.kind,
                 operation=excluded.operation,
                 interval_seconds=CASE
                     WHEN plugin_schedule.interval_seconds IS NULL THEN excluded.interval_seconds
                     WHEN excluded.interval_seconds IS NULL THEN NULL
                     WHEN plugin_schedule.interval_seconds < excluded.interval_seconds
                       THEN excluded.interval_seconds
                     ELSE plugin_schedule.interval_seconds
                 END,
                 catch_up=excluded.catch_up,
                 updated_at=excluded.updated_at
             WHERE plugin_schedule.plugin_version IS NOT excluded.plugin_version
                OR plugin_schedule.worker_id IS NOT excluded.worker_id
                OR plugin_schedule.kind IS NOT excluded.kind
                OR plugin_schedule.operation IS NOT excluded.operation
                OR plugin_schedule.catch_up IS NOT excluded.catch_up
                OR (plugin_schedule.interval_seconds IS NULL)
                   != (excluded.interval_seconds IS NULL)
                OR plugin_schedule.interval_seconds < excluded.interval_seconds",
            params![
                manifest.plugin_id,
                manifest.version,
                trigger.worker,
                trigger.id,
                trigger_kind(trigger.kind),
                trigger.operation,
                minimum,
                trigger_catch_up(trigger.catch_up),
                trigger.default_enabled as i64,
                initial_next,
                now,
            ],
        )?;
        if app_startup {
            match trigger.kind {
                PluginTriggerKind::Startup => {
                    conn.execute(
                        "UPDATE plugin_schedule SET next_run_at=?3, updated_at=?3
                         WHERE plugin_id=?1 AND trigger_id=?2 AND enabled=1 AND paused=0",
                        params![manifest.plugin_id, trigger.id, now],
                    )?;
                }
                PluginTriggerKind::Interval if trigger.catch_up == PluginTriggerCatchUp::Skip => {
                    conn.execute(
                        "UPDATE plugin_schedule
                         SET next_run_at=?3 + interval_seconds, updated_at=?3
                         WHERE plugin_id=?1 AND trigger_id=?2 AND enabled=1 AND paused=0
                           AND next_run_at IS NOT NULL AND next_run_at<?3",
                        params![manifest.plugin_id, trigger.id, now],
                    )?;
                }
                PluginTriggerKind::Interval | PluginTriggerKind::Resume => {}
            }
        }
    }
    Ok(())
}

/// Materialize one installed plugin's declared schedules on demand.
///
/// The management UI can be opened before the scheduler's periodic reconciliation, including
/// while the plugin itself is disabled. Persisting declarations here keeps controls immediately
/// available without making the frontend synthesize scheduler state.
pub fn reconcile_plugin(user_root: &std::path::Path, plugin_id: &str) -> Result<(), String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let raw: String = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry
             WHERE plugin_id=?1 AND status!='uninstalled'",
            [plugin_id],
            |row| row.get(0),
        )
        .map_err(|_| "PLUGIN_SCHEDULE_NOT_FOUND".to_owned())?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|_| "PLUGIN_SCHEDULE_MANIFEST_INVALID".to_owned())?;
    let now = chrono::Utc::now().timestamp();
    // 先查已有触发器再 upsert：IMMEDIATE 避免 BUSY_SNAPSHOT，锁争用时整体重做。
    super::schedule_store::reconcile_manifests(&conn, std::slice::from_ref(&manifest), now, false)
        .map_err(|error| error.to_string())
}

fn initial_next_run(trigger: &PluginTriggerManifest, now: i64) -> Option<i64> {
    if !trigger.default_enabled {
        return None;
    }
    match trigger.kind {
        PluginTriggerKind::Interval => trigger
            .minimum_interval_seconds
            .map(|seconds| now + seconds as i64),
        PluginTriggerKind::Startup => Some(now),
        PluginTriggerKind::Resume => None,
    }
}
