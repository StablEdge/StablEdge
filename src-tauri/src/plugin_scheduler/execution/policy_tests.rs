//! 定时触发的执行策略：`dev_unrestricted` Worker 以本电脑模式（unrestricted）调用，
//! 且照常经 broker 的用户授权检查，未授权直接拒绝。

use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};

use super::schedule_policy;
use crate::plugin_scheduler::tests::schedule_fixture;
use crate::plugin_scheduler::{DueSchedule, PluginScheduler};
use crate::plugin_worker::broker::tests::test_broker;
use crate::plugin_worker::policy::PLUGIN_WORKER_POLICY_DENIED;
use crate::plugin_worker::types::WorkerExecutionPolicy;
use crate::state::{AccountScope, AccountScopeSnapshot};
use crate::storage::db::user_schema::open_user_db;

const PLUGIN_ID: &str = "example.plugin";
const PLUGIN_VERSION: &str = "1.0.0";
const WORKER_ID: &str = "sync";
const TRIGGER_ID: &str = "sync-docs";
const OPERATION: &str = "docs.sync";
const USER: &str = "test-user";
const INTERVAL_SECONDS: i64 = 900;

fn due_schedule() -> DueSchedule {
    DueSchedule {
        scope_user_hash: USER.to_owned(),
        plugin_id: PLUGIN_ID.to_owned(),
        plugin_version: PLUGIN_VERSION.to_owned(),
        worker_id: WORKER_ID.to_owned(),
        trigger_id: TRIGGER_ID.to_owned(),
        kind: "interval".to_owned(),
        operation: OPERATION.to_owned(),
        interval_seconds: Some(INTERVAL_SECONDS),
        catch_up: "once".to_owned(),
        input_json: "{}".to_owned(),
        cursor_json: "null".to_owned(),
        scheduled_at: 0,
        failure_count: 0,
        scheduler_generation: 0,
    }
}

/// 改写夹具 manifest 里唯一 Worker 的一个字段（`isolation` / `execution_policy`）。
fn set_worker_field(root: &Path, field: &str, value: &str) {
    let conn = open_user_db(root).expect("db");
    let raw: String = conn
        .query_row(
            "SELECT manifest_json FROM plugin_registry WHERE plugin_id=?1",
            [PLUGIN_ID],
            |row| row.get(0),
        )
        .expect("manifest");
    let mut manifest: Value = serde_json::from_str(&raw).expect("manifest json");
    manifest["workers"][0][field] = json!(value);
    conn.execute(
        "UPDATE plugin_registry SET manifest_json=?1 WHERE plugin_id=?2",
        rusqlite::params![manifest.to_string(), PLUGIN_ID],
    )
    .expect("update manifest");
}

#[test]
fn dev_unrestricted_worker_is_scheduled_as_unrestricted() {
    let (root, _) = schedule_fixture();
    set_worker_field(root.path(), "isolation", "dev_unrestricted");
    assert_eq!(
        schedule_policy(root.path(), &due_schedule()),
        Ok(WorkerExecutionPolicy::Unrestricted)
    );
}

#[test]
fn sandboxed_worker_keeps_declared_policy() {
    let (root, _) = schedule_fixture();
    assert_eq!(
        schedule_policy(root.path(), &due_schedule()),
        Ok(WorkerExecutionPolicy::Sandbox)
    );
    set_worker_field(root.path(), "execution_policy", "trusted");
    assert_eq!(
        schedule_policy(root.path(), &due_schedule()),
        Ok(WorkerExecutionPolicy::Trusted)
    );
}

#[tokio::test]
async fn ungranted_dev_unrestricted_trigger_is_denied_by_broker() {
    let (root, _) = schedule_fixture();
    set_worker_field(root.path(), "isolation", "dev_unrestricted");
    let scope = Arc::new(AccountScope::new(AccountScopeSnapshot {
        user_id: USER.to_owned(),
        user_hash: USER.to_owned(),
        user_root: root.path().to_path_buf(),
        ..Default::default()
    }));
    let scheduler = PluginScheduler::new(scope, Arc::new(test_broker(root.path())));
    let conn = open_user_db(root.path()).expect("db");
    conn.execute(
        "INSERT INTO plugin_schedule (
             plugin_id, plugin_version, worker_id, trigger_id, kind, operation,
             interval_seconds, catch_up, enabled, paused, lease_owner, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, 'interval', ?5, ?6, 'once', 1, 0, ?7, 1, 1)",
        rusqlite::params![
            PLUGIN_ID,
            PLUGIN_VERSION,
            WORKER_ID,
            TRIGGER_ID,
            OPERATION,
            INTERVAL_SECONDS,
            scheduler.lease_owner,
        ],
    )
    .expect("leased schedule");

    scheduler.execute(due_schedule()).await;

    let (error_code, failure_count): (Option<String>, i64) = conn
        .query_row(
            "SELECT last_error_code, failure_count FROM plugin_schedule
             WHERE plugin_id=?1 AND trigger_id=?2",
            [PLUGIN_ID, TRIGGER_ID],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("schedule state");
    assert_eq!(error_code.as_deref(), Some(PLUGIN_WORKER_POLICY_DENIED));
    assert_eq!(failure_count, 1);
}
