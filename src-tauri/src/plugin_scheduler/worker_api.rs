//! Worker 经 host.schedule.* 管理自身已声明触发器：upsert / remove / pause 与参数校验。

use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

use crate::plugin::manifest::{PluginManifest, PluginTriggerKind, PluginTriggerManifest};
use crate::plugin_worker::types::WorkerCaller;
use crate::storage::db::user_schema::open_user_db;

use super::manifest_sync::{trigger_catch_up, trigger_kind};
use super::{MAX_CURSOR_BYTES, MAX_INPUT_BYTES, MAX_NEXT_RUN_AHEAD_SECONDS};

fn declared_trigger(
    user_root: &std::path::Path,
    caller: &WorkerCaller,
    trigger_id: &str,
) -> Result<(PluginTriggerManifest, PluginManifest), String> {
    let conn = open_user_db(user_root).map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?;
    let raw: String = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry
             WHERE plugin_id=?1 AND version=?2 AND status='enabled'",
            params![caller.plugin_id, caller.plugin_version],
            |row| row.get(0),
        )
        .map_err(|_| "PLUGIN_SCHEDULE_PLUGIN_DISABLED".to_owned())?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|_| "PLUGIN_SCHEDULE_MANIFEST_INVALID".to_owned())?;
    let trigger = manifest
        .triggers
        .iter()
        .find(|trigger| trigger.id == trigger_id && trigger.worker == caller.worker_id)
        .cloned()
        .ok_or_else(|| "PLUGIN_SCHEDULE_TRIGGER_NOT_DECLARED".to_owned())?;
    Ok((trigger, manifest))
}

pub fn upsert_from_worker(
    user_root: &std::path::Path,
    caller: &WorkerCaller,
    params: &Value,
) -> Result<Value, String> {
    let trigger_id = required_text(params, "trigger_id")?;
    let (trigger, manifest) = declared_trigger(user_root, caller, trigger_id)?;
    let now = chrono::Utc::now().timestamp();
    let interval = match trigger.kind {
        PluginTriggerKind::Interval => {
            let minimum = trigger.minimum_interval_seconds.unwrap_or(60);
            let requested = params
                .get("interval_seconds")
                .and_then(Value::as_u64)
                .unwrap_or(minimum);
            if requested < minimum || requested > 7 * 24 * 60 * 60 {
                return Err("PLUGIN_SCHEDULE_INTERVAL_INVALID".to_owned());
            }
            Some(requested as i64)
        }
        PluginTriggerKind::Startup | PluginTriggerKind::Resume => {
            if params.get("interval_seconds").is_some() {
                return Err("PLUGIN_SCHEDULE_INTERVAL_INVALID".to_owned());
            }
            None
        }
    };
    let conn = open_user_db(user_root).map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?;
    let existing = conn
        .query_row(
            "SELECT input_json, cursor_json, enabled, paused FROM plugin_schedule
             WHERE plugin_id=?1 AND trigger_id=?2",
            params![caller.plugin_id, trigger_id],
            |row| {
                Ok(ExistingSchedule {
                    input_json: row.get(0)?,
                    cursor_json: row.get(1)?,
                    enabled: row.get::<_, i64>(2)? != 0,
                    paused: row.get::<_, i64>(3)? != 0,
                })
            },
        )
        .optional()
        .map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?;
    let input_json = if let Some(input) = params.get("input") {
        if !input.is_object() {
            return Err("PLUGIN_SCHEDULE_INPUT_INVALID".to_owned());
        }
        serde_json::to_string(input).map_err(|_| "PLUGIN_SCHEDULE_INPUT_INVALID".to_owned())?
    } else {
        existing
            .as_ref()
            .map(|row| row.input_json.clone())
            .unwrap_or_else(|| "{}".to_owned())
    };
    if input_json.len() > MAX_INPUT_BYTES {
        return Err("PLUGIN_SCHEDULE_INPUT_TOO_LARGE".to_owned());
    }
    let cursor_json = if let Some(cursor) = params.get("cursor") {
        serde_json::to_string(cursor).map_err(|_| "PLUGIN_SCHEDULE_CURSOR_INVALID".to_owned())?
    } else {
        existing
            .as_ref()
            .map(|row| row.cursor_json.clone())
            .unwrap_or_else(|| "null".to_owned())
    };
    if cursor_json.len() > MAX_CURSOR_BYTES {
        return Err("PLUGIN_SCHEDULE_CURSOR_TOO_LARGE".to_owned());
    }
    let (enabled, paused) = requested_switches(params, existing.as_ref(), &trigger);
    let default_next = match trigger.kind {
        PluginTriggerKind::Interval => interval.map(|seconds| now + seconds),
        PluginTriggerKind::Startup => Some(now),
        PluginTriggerKind::Resume => None,
    };
    let requested_next = params.get("next_run_at").and_then(Value::as_i64);
    let next_run_at = if enabled && !paused {
        requested_next
            .map(|value| value.max(now).min(now + MAX_NEXT_RUN_AHEAD_SECONDS))
            .or(default_next)
    } else {
        None
    };
    conn.execute(
        "INSERT INTO plugin_schedule (
             plugin_id, plugin_version, worker_id, trigger_id, kind, operation,
             interval_seconds, catch_up, enabled, paused, input_json, cursor_json,
             next_run_at, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?14, ?10, ?11, ?12, ?13, ?13)
         ON CONFLICT(plugin_id, trigger_id) DO UPDATE SET
             plugin_version=excluded.plugin_version,
             worker_id=excluded.worker_id,
             kind=excluded.kind,
             operation=excluded.operation,
             interval_seconds=excluded.interval_seconds,
             catch_up=excluded.catch_up,
             enabled=excluded.enabled,
             paused=excluded.paused,
             input_json=excluded.input_json,
             cursor_json=excluded.cursor_json,
             next_run_at=excluded.next_run_at,
             lease_owner=NULL,
             lease_expires_at=NULL,
             updated_at=excluded.updated_at",
        params![
            caller.plugin_id,
            manifest.version,
            trigger.worker,
            trigger.id,
            trigger_kind(trigger.kind),
            trigger.operation,
            interval,
            trigger_catch_up(trigger.catch_up),
            enabled as i64,
            input_json,
            cursor_json,
            next_run_at,
            now,
            paused as i64,
        ],
    )
    .map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?;
    schedule_state(&conn, &caller.plugin_id, trigger_id)
}

/// upsert 前已有的一行；参数里没带的字段沿用它。
struct ExistingSchedule {
    input_json: String,
    cursor_json: String,
    enabled: bool,
    paused: bool,
}

/// 算 upsert 后的 `(enabled, paused)`。参数带了 `enabled` 就照办并解除暂停；没带时不能按启用处理
/// （P3），否则用户在详情页停用 / 暂停的任务、清单里 `default_enabled: false` 的任务会被
/// Worker 顺手打开：有旧行沿用旧行的两个开关，没有旧行用清单的 `default_enabled`、不暂停。
fn requested_switches(
    params: &Value,
    existing: Option<&ExistingSchedule>,
    trigger: &PluginTriggerManifest,
) -> (bool, bool) {
    if let Some(enabled) = params.get("enabled").and_then(Value::as_bool) {
        return (enabled, false);
    }
    match existing {
        Some(row) => (row.enabled, row.paused),
        None => (trigger.default_enabled, false),
    }
}

pub fn remove_from_worker(
    user_root: &std::path::Path,
    caller: &WorkerCaller,
    params: &Value,
) -> Result<Value, String> {
    let trigger_id = required_text(params, "trigger_id")?;
    let _ = declared_trigger(user_root, caller, trigger_id)?;
    let conn = open_user_db(user_root).map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?;
    let now = chrono::Utc::now().timestamp();
    conn.execute(
        "UPDATE plugin_schedule
         SET enabled=0, paused=1, next_run_at=NULL,
             lease_owner=NULL, lease_expires_at=NULL, updated_at=?3
         WHERE plugin_id=?1 AND trigger_id=?2",
        params![caller.plugin_id, trigger_id, now],
    )
    .map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?;
    Ok(json!({ "removed": true, "trigger_id": trigger_id }))
}

pub fn pause_from_worker(
    user_root: &std::path::Path,
    caller: &WorkerCaller,
    params: &Value,
) -> Result<Value, String> {
    let trigger_id = required_text(params, "trigger_id")?;
    let (trigger, _) = declared_trigger(user_root, caller, trigger_id)?;
    let paused = params
        .get("paused")
        .and_then(Value::as_bool)
        .ok_or_else(|| "PLUGIN_SCHEDULE_PAUSED_REQUIRED".to_owned())?;
    let conn = open_user_db(user_root).map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?;
    let now = chrono::Utc::now().timestamp();
    let next_run = if paused {
        None
    } else {
        match trigger.kind {
            PluginTriggerKind::Interval => {
                Some(now + trigger.minimum_interval_seconds.unwrap_or(60) as i64)
            }
            PluginTriggerKind::Startup => Some(now),
            PluginTriggerKind::Resume => None,
        }
    };
    let changed = conn
        .execute(
            "UPDATE plugin_schedule
             SET paused=?3, next_run_at=?4,
                 lease_owner=NULL, lease_expires_at=NULL, updated_at=?5
             WHERE plugin_id=?1 AND trigger_id=?2 AND enabled=1",
            params![caller.plugin_id, trigger_id, paused as i64, next_run, now,],
        )
        .map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?;
    if changed == 0 {
        return Err("PLUGIN_SCHEDULE_NOT_FOUND".to_owned());
    }
    schedule_state(&conn, &caller.plugin_id, trigger_id)
}

fn schedule_state(
    conn: &rusqlite::Connection,
    plugin_id: &str,
    trigger_id: &str,
) -> Result<Value, String> {
    conn.query_row(
        "SELECT enabled, paused, interval_seconds, next_run_at, failure_count,
                backoff_until, last_error_code
         FROM plugin_schedule WHERE plugin_id=?1 AND trigger_id=?2",
        params![plugin_id, trigger_id],
        |row| {
            Ok(json!({
                "trigger_id": trigger_id,
                "enabled": row.get::<_, i64>(0)? != 0,
                "paused": row.get::<_, i64>(1)? != 0,
                "interval_seconds": row.get::<_, Option<i64>>(2)?,
                "next_run_at": row.get::<_, Option<i64>>(3)?,
                "failure_count": row.get::<_, u32>(4)?,
                "backoff_until": row.get::<_, Option<i64>>(5)?,
                "last_error_code": row.get::<_, Option<String>>(6)?,
            }))
        },
    )
    .optional()
    .map_err(|error| format!("PLUGIN_SCHEDULE_DB:{error}"))?
    .ok_or_else(|| "PLUGIN_SCHEDULE_NOT_FOUND".to_owned())
}

fn required_text<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("PLUGIN_SCHEDULE_PARAM_REQUIRED:{key}"))
}

#[cfg(test)]
#[path = "worker_api_tests.rs"]
mod tests;
