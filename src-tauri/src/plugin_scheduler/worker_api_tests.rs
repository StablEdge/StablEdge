//! P3：Worker 调 `host.schedule.upsert` 不带 `enabled` 时不改启用和暂停状态——有旧行沿用旧行，
//! 没有旧行按清单的 `default_enabled`；显式带 `enabled` 才照办并解除暂停。

use rusqlite::params;
use serde_json::{json, Value};

use super::{requested_switches, upsert_from_worker, ExistingSchedule};
use crate::plugin::manifest::PluginManifest;
use crate::plugin_scheduler::tests::schedule_fixture;
use crate::storage::db::user_schema::open_user_db;

const PLUGIN: &str = "example.plugin";
const TRIGGER: &str = "sync-docs";
const INTERVAL_SECONDS: u64 = 1800;
const UPDATED_INTERVAL_SECONDS: u64 = 3600;

fn upsert(
    root: &std::path::Path,
    caller: &crate::plugin_worker::types::WorkerCaller,
    extra: Value,
) -> Value {
    let mut params = json!({ "trigger_id": TRIGGER });
    if let (Some(target), Some(source)) = (params.as_object_mut(), extra.as_object()) {
        target.extend(source.clone());
    }
    upsert_from_worker(root, caller, &params).expect("upsert")
}

/// 照宿主详情页的停用 / 暂停命令改行（`plugin_schedule_set_enabled` / `plugin_schedule_set_paused`）。
fn user_sets(root: &std::path::Path, column: &str, value: bool) {
    let conn = open_user_db(root).expect("db");
    conn.execute(
        &format!(
            "UPDATE plugin_schedule SET {column}=?3, next_run_at=NULL
             WHERE plugin_id=?1 AND trigger_id=?2"
        ),
        params![PLUGIN, TRIGGER, value as i64],
    )
    .expect("user change");
}

fn declared_trigger() -> crate::plugin::manifest::PluginTriggerManifest {
    let (root, _) = schedule_fixture();
    let conn = open_user_db(root.path()).expect("db");
    let raw: String = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry WHERE plugin_id=?1",
            [PLUGIN],
            |row| row.get(0),
        )
        .expect("manifest");
    let manifest: PluginManifest = serde_json::from_str(&raw).expect("parse");
    manifest.triggers[0].clone()
}

#[test]
fn new_row_without_enabled_follows_default_enabled() {
    let (root, caller) = schedule_fixture();
    let state = upsert(root.path(), &caller, json!({}));
    assert_eq!(
        state["enabled"], false,
        "fixture declares default_enabled=false"
    );
    assert_eq!(state["paused"], false);
    assert_eq!(state["next_run_at"], Value::Null);

    let mut trigger = declared_trigger();
    trigger.default_enabled = true;
    assert_eq!(
        requested_switches(&json!({}), None, &trigger),
        (true, false)
    );
}

#[test]
fn user_disabled_schedule_stays_disabled_when_enabled_is_omitted() {
    let (root, caller) = schedule_fixture();
    upsert(root.path(), &caller, json!({ "enabled": true }));
    user_sets(root.path(), "enabled", false);

    let state = upsert(
        root.path(),
        &caller,
        json!({ "interval_seconds": UPDATED_INTERVAL_SECONDS }),
    );
    assert_eq!(state["enabled"], false);
    assert_eq!(state["next_run_at"], Value::Null);
    assert_eq!(state["interval_seconds"], UPDATED_INTERVAL_SECONDS);
}

#[test]
fn user_paused_schedule_stays_paused_when_enabled_is_omitted() {
    let (root, caller) = schedule_fixture();
    upsert(
        root.path(),
        &caller,
        json!({ "enabled": true, "interval_seconds": INTERVAL_SECONDS }),
    );
    user_sets(root.path(), "paused", true);

    let state = upsert(
        root.path(),
        &caller,
        json!({ "input": { "scope": "docs" } }),
    );
    assert_eq!(state["enabled"], true);
    assert_eq!(state["paused"], true);
    assert_eq!(state["next_run_at"], Value::Null);
}

#[test]
fn explicit_enabled_is_applied_and_clears_pause() {
    let (root, caller) = schedule_fixture();
    upsert(root.path(), &caller, json!({ "enabled": true }));
    user_sets(root.path(), "paused", true);

    let resumed = upsert(root.path(), &caller, json!({ "enabled": true }));
    assert_eq!(resumed["enabled"], true);
    assert_eq!(resumed["paused"], false);
    assert!(resumed["next_run_at"].is_i64());

    let disabled = upsert(root.path(), &caller, json!({ "enabled": false }));
    assert_eq!(disabled["enabled"], false);
    assert_eq!(disabled["next_run_at"], Value::Null);
}

#[test]
fn existing_row_switches_win_over_default_enabled() {
    let mut trigger = declared_trigger();
    trigger.default_enabled = true;
    let row = ExistingSchedule {
        input_json: "{}".to_owned(),
        cursor_json: "null".to_owned(),
        enabled: false,
        paused: true,
    };
    assert_eq!(
        requested_switches(&json!({}), Some(&row), &trigger),
        (false, true)
    );
    assert_eq!(
        requested_switches(&json!({ "enabled": "yes" }), Some(&row), &trigger),
        (false, true),
        "non-boolean enabled is treated as omitted"
    );
}
