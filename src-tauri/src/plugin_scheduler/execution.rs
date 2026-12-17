//! 单次执行的输入 / 输出与策略：组装触发上下文、解析 Worker 输出里的下次运行提示、解析执行策略。

use rusqlite::params;
use serde_json::{json, Value};

use crate::plugin::manifest::PluginManifest;
use crate::plugin_worker::policy::worker_execution_policy;
use crate::plugin_worker::types::WorkerExecutionPolicy;
use crate::storage::db::user_schema::open_user_db;

use super::{DueSchedule, MAX_NEXT_RUN_AHEAD_SECONDS};

pub(super) fn schedule_input(schedule: &DueSchedule) -> Value {
    let mut input = serde_json::from_str::<Value>(&schedule.input_json)
        .ok()
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    let cursor = serde_json::from_str::<Value>(&schedule.cursor_json).unwrap_or(Value::Null);
    input.insert(
        "_trigger".to_owned(),
        json!({
            "id": schedule.trigger_id,
            "kind": schedule.kind,
            "reason": schedule.kind,
            "scheduled_at": schedule.scheduled_at,
            "cursor": cursor,
        }),
    );
    Value::Object(input)
}

pub(super) fn worker_output(result_json: &str) -> Option<Value> {
    let root: Value = serde_json::from_str(result_json).ok()?;
    Some(root.get("output").cloned().unwrap_or(root))
}

pub(super) fn next_run_after_success(
    schedule: &DueSchedule,
    output: Option<&Value>,
    now: i64,
) -> Option<i64> {
    let minimum = schedule.interval_seconds.unwrap_or(60).max(60);
    if let Some(seconds) = output
        .and_then(|value| value.get("next_run_in_seconds"))
        .and_then(Value::as_i64)
    {
        return Some(now + seconds.max(minimum).min(MAX_NEXT_RUN_AHEAD_SECONDS));
    }
    if let Some(timestamp) = output
        .and_then(|value| value.get("next_run_at"))
        .and_then(Value::as_i64)
    {
        return Some(
            timestamp
                .max(now + minimum)
                .min(now + MAX_NEXT_RUN_AHEAD_SECONDS),
        );
    }
    if schedule.kind == "interval" {
        let _catch_up_once = schedule.catch_up == "once";
        Some(now + minimum)
    } else {
        None
    }
}

/// 定时触发用的执行策略，与 broker 启动拉起同一推导（[`worker_execution_policy`]）。
/// 放宽档的授权仍由 broker 在 `invoke` 里检查，未授权直接拒绝。
pub(super) fn schedule_policy(
    user_root: &std::path::Path,
    schedule: &DueSchedule,
) -> Result<WorkerExecutionPolicy, String> {
    let conn = open_user_db(user_root).map_err(|error| error.to_string())?;
    let raw: String = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry
             WHERE plugin_id=?1 AND version=?2 AND status='enabled'",
            params![schedule.plugin_id, schedule.plugin_version],
            |row| row.get(0),
        )
        .map_err(|_| "PLUGIN_SCHEDULE_PLUGIN_DISABLED".to_owned())?;
    let manifest: PluginManifest =
        serde_json::from_str(&raw).map_err(|_| "PLUGIN_SCHEDULE_MANIFEST_INVALID".to_owned())?;
    let worker = manifest
        .workers
        .iter()
        .find(|worker| worker.id == schedule.worker_id)
        .ok_or_else(|| "PLUGIN_SCHEDULE_WORKER_NOT_DECLARED".to_owned())?;
    Ok(worker_execution_policy(worker))
}

#[cfg(test)]
mod policy_tests;
