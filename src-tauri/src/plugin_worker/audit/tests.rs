use super::*;
use crate::plugin_worker::types::{WorkerExecutionPolicy, WorkerLayer};

const PLUGIN: &str = "example.target";
const OTHER_PLUGIN: &str = "example.other";
const STATUS_STARTED: &str = "started";
const STATUS_SUCCEEDED: &str = "succeeded";
const STATUS_CANCELLED: &str = "cancelled";

fn audit(audit_id: &str, plugin_id: &str, status: &str, created_at: i64) -> WorkerAuditRecord {
    WorkerAuditRecord {
        audit_id: audit_id.to_owned(),
        request_id: format!("req-{audit_id}"),
        plugin_id: plugin_id.to_owned(),
        plugin_version: Some("1.0.0".to_owned()),
        worker_id: Some("main".to_owned()),
        worker_instance_id: Some("instance-1".to_owned()),
        service_id: None,
        layer: WorkerLayer::Plugin,
        method: "sync.run".to_owned(),
        policy: WorkerExecutionPolicy::Trusted,
        status: status.to_owned(),
        error_code: (status == AUDIT_STATUS_FAILED)
            .then(|| format!("PLUGIN_WORKER_POLICY_DENIED:{audit_id}")),
        duration_ms: 7,
        created_at,
    }
}

#[test]
fn recent_failures_only_return_this_plugins_failed_calls_newest_first() {
    let root = tempfile::tempdir().unwrap();
    for item in [
        audit("old", PLUGIN, AUDIT_STATUS_FAILED, 1_000),
        audit("ok", PLUGIN, STATUS_SUCCEEDED, 2_000),
        audit("running", PLUGIN, STATUS_STARTED, 2_500),
        audit("cancel", PLUGIN, STATUS_CANCELLED, 2_800),
        audit("other", OTHER_PLUGIN, AUDIT_STATUS_FAILED, 3_000),
        audit("new", PLUGIN, AUDIT_STATUS_FAILED, 4_000),
    ] {
        record(root.path(), &item).unwrap();
    }

    let failures = list_recent_failures(root.path(), PLUGIN, None).unwrap();
    let ids: Vec<&str> = failures
        .iter()
        .map(|item| item.request_id.as_str())
        .collect();
    assert_eq!(ids, ["req-new", "req-old"]);
    let newest = &failures[0];
    assert_eq!(newest.created_at, 4_000);
    assert_eq!(newest.worker_id.as_deref(), Some("main"));
    assert_eq!(newest.service_id, None);
    assert_eq!(newest.method, "sync.run");
    assert_eq!(newest.policy, WorkerExecutionPolicy::Trusted.as_str());
    assert_eq!(
        newest.error.as_deref(),
        Some("PLUGIN_WORKER_POLICY_DENIED:new")
    );
    assert_eq!(newest.duration_ms, 7);
    assert!(list_recent_failures(root.path(), "example.none", None)
        .unwrap()
        .is_empty());
}

/// broker 的真实写法：先写 `started`，结束时同一 audit_id upsert 成 `failed`。
#[test]
fn a_started_row_upserted_to_failed_is_listed_once() {
    let root = tempfile::tempdir().unwrap();
    record(root.path(), &audit("call", PLUGIN, STATUS_STARTED, 1_000)).unwrap();
    assert!(list_recent_failures(root.path(), PLUGIN, None)
        .unwrap()
        .is_empty());
    record(
        root.path(),
        &audit("call", PLUGIN, AUDIT_STATUS_FAILED, 1_500),
    )
    .unwrap();
    let failures = list_recent_failures(root.path(), PLUGIN, None).unwrap();
    assert_eq!(failures.len(), 1);
    // upsert 不改 created_at：时间是调用开始时间。
    assert_eq!(failures[0].created_at, 1_000);
}

#[test]
fn limit_defaults_truncates_and_is_capped() {
    let root = tempfile::tempdir().unwrap();
    let total = RECENT_FAILURES_MAX_LIMIT + 5;
    for index in 0..total {
        let item = audit(
            &format!("f{index}"),
            PLUGIN,
            AUDIT_STATUS_FAILED,
            i64::from(index),
        );
        record(root.path(), &item).unwrap();
    }
    let count = |limit: Option<u32>| {
        list_recent_failures(root.path(), PLUGIN, limit)
            .unwrap()
            .len()
    };
    assert_eq!(count(None), RECENT_FAILURES_DEFAULT_LIMIT as usize);
    assert_eq!(count(Some(3)), 3);
    assert_eq!(
        count(Some(RECENT_FAILURES_MAX_LIMIT + 100)),
        RECENT_FAILURES_MAX_LIMIT as usize
    );
    assert_eq!(count(Some(0)), 1);
    let newest = list_recent_failures(root.path(), PLUGIN, Some(1)).unwrap();
    assert_eq!(newest[0].created_at, i64::from(total - 1));
}
