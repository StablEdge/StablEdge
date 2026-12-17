//! broker 两个入口拒绝以确认专用保留 id 为调用方的请求，且不留下任何审计行；对照组说明
//! 普通的非法调用方确实会先写 started 审计，用例能看出差别。

use super::*;
use crate::plugin_worker::broker::tests::{test_broker, test_caller};
use crate::plugin_worker::types::WorkerExecutionPolicy;
use crate::storage::db::user_schema::open_user_db;

/// 本机没有安装的普通插件 id：校验失败，但 started 审计已经写下。
const UNKNOWN_PLUGIN_ID: &str = "com.example.not-installed";
const METHOD: &str = "sample";
const TIMEOUT_MS: u64 = 100;

fn request_as(plugin_id: &str) -> WorkerInvokeRequest {
    let mut caller = test_caller();
    caller.plugin_id = plugin_id.to_owned();
    WorkerInvokeRequest {
        client_request_id: None,
        caller,
        service_id: None,
        method: METHOD.to_owned(),
        params_json: "{}".to_owned(),
        policy: WorkerExecutionPolicy::Unrestricted,
        timeout_ms: Some(TIMEOUT_MS),
    }
}

fn audit_rows(root: &std::path::Path, plugin_id: &str) -> i64 {
    open_user_db(root)
        .expect("db")
        .query_row(
            "SELECT COUNT(*) FROM plugin_worker_audit WHERE plugin_id=?1",
            [plugin_id],
            |row| row.get(0),
        )
        .expect("audit rows")
}

#[tokio::test]
async fn both_entries_reject_the_confirm_id_without_writing_audit() {
    let root = tempfile::tempdir().expect("root");
    let broker = test_broker(root.path());
    let invoked = broker
        .invoke(request_as(STUDIO_PREVIEW_CONFIRM_PLUGIN_ID))
        .await;
    assert_eq!(invoked.unwrap_err(), PLUGIN_WORKER_BINDING_INVALID);
    let notified = broker
        .invoke_if_running(request_as(STUDIO_PREVIEW_CONFIRM_PLUGIN_ID))
        .await;
    assert_eq!(notified.unwrap_err(), PLUGIN_WORKER_BINDING_INVALID);
    let rows = audit_rows(root.path(), STUDIO_PREVIEW_CONFIRM_PLUGIN_ID);
    assert_eq!(rows, 0);
}

#[tokio::test]
async fn an_ordinary_bad_caller_still_leaves_a_started_row() {
    let root = tempfile::tempdir().expect("root");
    let broker = test_broker(root.path());
    let result = broker.invoke(request_as(UNKNOWN_PLUGIN_ID)).await;
    assert!(result.is_err());
    assert!(audit_rows(root.path(), UNKNOWN_PLUGIN_ID) > 0);
}
