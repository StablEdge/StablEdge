//! 正式插件的 Worker 经宿主分发调 `host.agent.context.get`：没有 Worker 自己的
//! `agent.context` 授权先拒；授了也只在 Agent 带齐界面绑定的调用里可用，其余来源、缺绑定、
//! 绑定的会话不存在各报对应的 detail。会话有效时的读取在
//! `plugin::workspace::worker_context` 的用例里覆盖。

use serde_json::json;

use crate::plugin::generated_worker_protocol::methods::HOST_AGENT_CONTEXT_GET;
use crate::plugin::host_permissions::is_worker_grantable_permission;
use crate::plugin_worker::token::WorkerTokenBroker;
use crate::storage::db::user_schema::open_user_db;

use super::super::host_calls::dispatch_host_request;
use super::super::rpc::WorkerHostRequest;
use super::super::tests::scoped_manager;
use super::*;

const CONTEXT_PLUGIN_ID: &str = "example.context-worker";
const CONTEXT_WORKER_ID: &str = "main";
const PLUGIN_VERSION: &str = "1.0.0";
const WORKSPACE_ID: &str = "board";
const UNKNOWN_INSTANCE_ID: &str = "closed-session";
const PERMISSION_DENIED: &str = "PLUGIN_WORKER_PERMISSION_DENIED";
const SERVICE_WORKER_ID: &str = "service:example.ocr";

struct Fixture {
    root: tempfile::TempDir,
    manager: GlobalWorkerManager,
}

/// Worker 自己的 `agent.context` 授权行。
#[derive(Clone, Copy, PartialEq, Eq)]
enum Grant {
    Missing,
    /// 7c 之前就在 Worker 页授予的旧行（`granted_at` 早于 Q-169 起点）。
    Before7c,
    /// 走 Worker 页授予的写入本体。
    Current,
}

fn fixture(grant: Grant) -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let manager = scoped_manager(root.path());
    let manifest: crate::plugin::manifest::PluginManifest = serde_json::from_value(json!({
        "schema_version": 3,
        "plugin_id": CONTEXT_PLUGIN_ID,
        "name": "Context Worker",
        "version": PLUGIN_VERSION,
        "minimum_app_version": "0.4.5",
        "workers": [{
            "id": CONTEXT_WORKER_ID,
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 }
        }],
        "requested_permissions": [
            { "permission": PERMISSION_AGENT_CONTEXT, "worker": CONTEXT_WORKER_ID }
        ],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest");
    crate::plugin::registry::PluginRegistry::new(root.path().to_path_buf())
        .upsert(&manifest, "developer", "enabled", "hash", &[])
        .expect("register plugin");
    assert!(is_worker_grantable_permission(PERMISSION_AGENT_CONTEXT));
    if grant == Grant::Current {
        crate::plugin_worker::grant_suspension::write_worker_permission_grant(
            root.path(),
            CONTEXT_PLUGIN_ID,
            CONTEXT_WORKER_ID,
            PERMISSION_AGENT_CONTEXT,
            "{}",
            true,
        )
        .expect("grant");
    }
    if grant == Grant::Before7c {
        open_user_db(root.path())
            .expect("db")
            .execute(
                "INSERT INTO plugin_worker_grant (
                     plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
                 ) VALUES (?1, ?2, ?3, '{}', 'sandbox', 1, 0)",
                rusqlite::params![
                    CONTEXT_PLUGIN_ID,
                    CONTEXT_WORKER_ID,
                    PERMISSION_AGENT_CONTEXT
                ],
            )
            .expect("grant");
    }
    Fixture { root, manager }
}

fn caller(origin: WorkerCallerOrigin, bound: bool) -> WorkerCaller {
    WorkerCaller {
        plugin_id: CONTEXT_PLUGIN_ID.to_owned(),
        plugin_version: PLUGIN_VERSION.to_owned(),
        worker_id: CONTEXT_WORKER_ID.to_owned(),
        worker_instance_id: "instance".to_owned(),
        workspace_id: bound.then(|| WORKSPACE_ID.to_owned()),
        workspace_instance_id: bound.then(|| UNKNOWN_INSTANCE_ID.to_owned()),
        snapshot_version: bound.then_some(1),
        skill_name: bound.then(|| format!("plugin.{CONTEXT_PLUGIN_ID}")),
        thread_id: Some("thread-context".to_owned()),
        stream_id: None,
        user_id: None,
        origin,
    }
}

impl Fixture {
    async fn call(&self, caller: &WorkerCaller) -> Result<serde_json::Value, String> {
        let request = WorkerHostRequest {
            jsonrpc: "2.0".to_owned(),
            id: Some("1".to_owned()),
            method: HOST_AGENT_CONTEXT_GET.to_owned(),
            params: json!({}),
        };
        let tokens = WorkerTokenBroker::default();
        dispatch_host_request(Some((&tokens, caller, &self.manager, true)), &request).await
    }
}

fn unavailable(detail: &str) -> String {
    format!("{PLUGIN_WORKER_CONTEXT_UNAVAILABLE}:{detail}")
}

#[tokio::test]
async fn context_requires_the_worker_grant_first() {
    let fx = fixture(Grant::Missing);
    let error = fx
        .call(&caller(WorkerCallerOrigin::Agent, true))
        .await
        .unwrap_err();
    assert_eq!(error, PERMISSION_DENIED);
}

/// Q-169：7c 之前授予的 `agent.context` 不算，重新授予后才走到绑定校验。
#[tokio::test]
async fn grant_from_before_7c_is_denied_until_granted_again() {
    let fx = fixture(Grant::Before7c);
    let bound = caller(WorkerCallerOrigin::Agent, true);
    assert_eq!(fx.call(&bound).await.unwrap_err(), PERMISSION_DENIED);

    crate::plugin_worker::grant_suspension::write_worker_permission_grant(
        fx.root.path(),
        CONTEXT_PLUGIN_ID,
        CONTEXT_WORKER_ID,
        PERMISSION_AGENT_CONTEXT,
        "{}",
        true,
    )
    .expect("grant again");
    assert_eq!(
        fx.call(&bound).await.unwrap_err(),
        unavailable(DETAIL_SESSION_EXPIRED)
    );
}

// Global Service 进程的宿主调用身份是 `service:<服务 id>`（`invoke.rs`），授权表里没有这一行：
// 即使 Agent 带齐了界面绑定，也先在授权这一步被拒。
#[tokio::test]
async fn global_service_identity_has_no_context_grant() {
    let fx = fixture(Grant::Current);
    let mut service = caller(WorkerCallerOrigin::Agent, true);
    service.worker_id = SERVICE_WORKER_ID.to_owned();
    let error = fx.call(&service).await.unwrap_err();
    assert_eq!(error, PERMISSION_DENIED);
}

#[tokio::test]
async fn non_agent_or_unbound_calls_are_unavailable() {
    let fx = fixture(Grant::Current);
    for caller in [
        caller(WorkerCallerOrigin::Surface, true),
        caller(WorkerCallerOrigin::Agent, false),
    ] {
        let error = fx.call(&caller).await.unwrap_err();
        assert_eq!(error, unavailable(DETAIL_NOT_AGENT_BINDING));
    }
}

#[tokio::test]
async fn closed_session_reports_session_expired() {
    let fx = fixture(Grant::Current);
    let error = fx
        .call(&caller(WorkerCallerOrigin::Agent, true))
        .await
        .unwrap_err();
    assert_eq!(error, unavailable(DETAIL_SESSION_EXPIRED));
}

#[test]
fn workspace_errors_map_to_details() {
    let rate = context_error(PluginWorkspaceError::ReadRateLimited);
    assert!(
        rate.starts_with(workspace_codes::PLUGIN_WORKSPACE_RATE_LIMITED),
        "{rate}"
    );
    assert_eq!(
        context_error(PluginWorkspaceError::PermissionDenied),
        unavailable(DETAIL_BINDING_REVOKED)
    );
    assert_eq!(
        context_error(PluginWorkspaceError::Storage),
        unavailable(DETAIL_STORAGE)
    );
}
