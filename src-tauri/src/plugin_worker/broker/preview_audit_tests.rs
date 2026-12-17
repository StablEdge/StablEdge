//! 预览 Worker 调用的审计行记实际档位：trusted 请求按沙箱跑，审计行就写 sandbox，
//! 不写请求档。正式插件的审计仍记请求档（`invoke_inner` 的正式路径没改）。
//!
//! 预览包的 Worker 入口扩展名不受支持（`UNSPAWNABLE_ENTRYPOINT`）：调用走完全部校验后在
//! 选运行时处返回 [`RUNTIME_UNSUPPORTED`]，审计行照常写完，用例不真的拉起进程。

use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin_worker::broker::tests::{
    open_worker_preview, preview_worker_manifest, preview_worker_request,
    test_broker_with_workspace, RUNTIME_UNSUPPORTED,
};
use crate::plugin_worker::types::WorkerExecutionPolicy::{self, Sandbox, Trusted};
use crate::storage::db::user_schema::open_user_db;

use super::ISOLATION_SANDBOXED_PLUGIN;

const REAL_PLUGIN_ID: &str = "com.example.preview-audit";

/// 预览包里唯一的 Worker 是沙箱档；按 `requested` 从预览界面调一次，返回审计行记下的档位。
async fn audited_policy(requested: WorkerExecutionPolicy) -> Vec<String> {
    let root = tempfile::tempdir().expect("root");
    let (broker, workspace) = test_broker_with_workspace(root.path());
    let manifest = preview_worker_manifest(REAL_PLUGIN_ID, ISOLATION_SANDBOXED_PLUGIN);
    let (_binding, instance_id) = open_worker_preview(&workspace, root.path(), manifest);
    let error = broker
        .invoke(preview_worker_request(&instance_id, requested))
        .await
        .expect_err("unspawnable entrypoint stops at runtime selection");
    assert_eq!(error, RUNTIME_UNSUPPORTED);
    let conn = open_user_db(root.path()).expect("db");
    let mut stmt = conn
        .prepare("SELECT policy FROM plugin_worker_audit WHERE plugin_id=?1")
        .expect("prepare");
    let rows = stmt
        .query_map([STUDIO_PREVIEW_PLUGIN_ID], |row| row.get::<_, String>(0))
        .expect("query");
    rows.map(|row| row.expect("row")).collect()
}

#[tokio::test]
async fn trusted_preview_call_is_audited_as_sandbox() {
    assert_eq!(audited_policy(Trusted).await, [Sandbox.as_str()]);
}

#[tokio::test]
async fn sandbox_preview_call_is_audited_as_sandbox() {
    assert_eq!(audited_policy(Sandbox).await, [Sandbox.as_str()]);
}
