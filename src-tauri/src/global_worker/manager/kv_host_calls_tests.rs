//! 正式插件的 Worker 经宿主分发调 `host.kv.*`：没有 `storage.kv` 授权一律拒绝；授权后
//! 存取、翻页、删除走通，键名、缺参与超限各自报对应的码。预览分支的用例在
//! `preview_host_calls_tests.rs`。

use serde_json::{json, Value};

use crate::plugin::host_permissions::{is_worker_grantable_permission, PERMISSION_STORAGE_KV};
use crate::plugin::workspace::MAX_KV_ITEM_BYTES;
use crate::plugin_worker::token::WorkerTokenBroker;
use crate::storage::db::user_schema::open_user_db;

use super::super::host_calls::dispatch_host_request;
use super::super::rpc::WorkerHostRequest;
use super::super::tests::scoped_manager;
use super::*;

const KV_PLUGIN_ID: &str = "example.kv-worker";
const KV_WORKER_ID: &str = "main";
const PERMISSION_DENIED: &str = "PLUGIN_WORKER_PERMISSION_DENIED";
const METHOD_NOT_ALLOWED: &str = "PLUGIN_WORKER_HOST_METHOD_NOT_ALLOWED";
const UNKNOWN_KV_METHOD: &str = "host.kv.watch";
/// Global Service 进程里的宿主调用身份：调用方插件 id + `service:<服务 id>`（`invoke.rs`）。
const SERVICE_WORKER_ID: &str = "service:example.ocr";

struct Fixture {
    _root: tempfile::TempDir,
    manager: GlobalWorkerManager,
}

fn fixture(granted: bool) -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let manager = scoped_manager(root.path());
    let manifest: crate::plugin::manifest::PluginManifest = serde_json::from_value(json!({
        "schema_version": 3,
        "plugin_id": KV_PLUGIN_ID,
        "name": "KV Worker",
        "version": "1.0.0",
        "minimum_app_version": "0.4.5",
        "workers": [{
            "id": KV_WORKER_ID,
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 }
        }],
        "requested_permissions": [
            { "permission": PERMISSION_STORAGE_KV, "worker": KV_WORKER_ID }
        ],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest");
    crate::plugin::registry::PluginRegistry::new(root.path().to_path_buf())
        .upsert(&manifest, "developer", "enabled", "hash", &[])
        .expect("register plugin");
    if granted {
        // 与 Worker 授权页（`plugin_worker_grant_permission`）写入的同一种行。
        assert!(is_worker_grantable_permission(PERMISSION_STORAGE_KV));
        open_user_db(root.path())
            .expect("db")
            .execute(
                "INSERT INTO plugin_worker_grant (
                     plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
                 ) VALUES (?1, ?2, ?3, '{}', 'sandbox', 1, 0)",
                rusqlite::params![KV_PLUGIN_ID, KV_WORKER_ID, PERMISSION_STORAGE_KV],
            )
            .expect("grant");
    }
    Fixture {
        _root: root,
        manager,
    }
}

impl Fixture {
    async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        self.call_as(KV_WORKER_ID, method, params).await
    }

    async fn call_as(&self, worker_id: &str, method: &str, params: Value) -> Result<Value, String> {
        let caller = WorkerCaller {
            plugin_id: KV_PLUGIN_ID.to_owned(),
            plugin_version: "1.0.0".to_owned(),
            worker_id: worker_id.to_owned(),
            worker_instance_id: "instance".to_owned(),
            workspace_id: None,
            workspace_instance_id: None,
            snapshot_version: None,
            skill_name: None,
            thread_id: None,
            stream_id: None,
            user_id: None,
            origin: Default::default(),
        };
        let request = WorkerHostRequest {
            jsonrpc: "2.0".to_owned(),
            id: Some("1".to_owned()),
            method: method.to_owned(),
            params,
        };
        let tokens = WorkerTokenBroker::default();
        dispatch_host_request(Some((&tokens, &caller, &self.manager, false)), &request).await
    }
}

#[tokio::test]
async fn kv_requires_storage_kv_grant() {
    let fx = fixture(false);
    for (method, params) in [
        (KV_GET, json!({ "key": "a" })),
        (KV_SET, json!({ "key": "a", "value": 1 })),
        (KV_DELETE, json!({ "key": "a" })),
        (KV_LIST, json!({})),
    ] {
        assert_eq!(
            fx.call(method, params).await.unwrap_err(),
            PERMISSION_DENIED
        );
    }
}

// 授权按「插件 id + Worker id」记；服务进程的身份是 `service:<服务 id>`，授权表里不会有这一行。
#[tokio::test]
async fn global_service_identity_has_no_kv_grant() {
    let fx = fixture(true);
    let denied = fx
        .call_as(SERVICE_WORKER_ID, KV_GET, json!({ "key": "a" }))
        .await
        .unwrap_err();
    assert_eq!(denied, PERMISSION_DENIED);
}

// 存 null 与键不存在用 get 分不出，只有 list 看得到这个键（手册据此要求不要存 null）。
#[tokio::test]
async fn stored_null_reads_like_a_missing_key() {
    let fx = fixture(true);
    let stored = fx
        .call(KV_SET, json!({ "key": "nothing", "value": null }))
        .await
        .unwrap();
    assert_eq!(stored, json!({ "stored": true }));
    let got = fx.call(KV_GET, json!({ "key": "nothing" })).await.unwrap();
    assert_eq!(got, json!({ "value": null }));
    let page = fx.call(KV_LIST, json!({})).await.unwrap();
    assert_eq!(page["items"][0]["key"], "nothing");
}

#[tokio::test]
async fn granted_worker_round_trips_json_values() {
    let fx = fixture(true);
    let value = json!({ "cursor": "abc", "n": [1, 2] });
    let missing = fx
        .call(KV_GET, json!({ "key": "sync.state" }))
        .await
        .unwrap();
    assert_eq!(missing, json!({ "value": null }));
    let stored = fx
        .call(KV_SET, json!({ "key": "sync.state", "value": value }))
        .await
        .unwrap();
    assert_eq!(stored, json!({ "stored": true }));
    let got = fx
        .call(KV_GET, json!({ "key": "sync.state" }))
        .await
        .unwrap();
    assert_eq!(got, json!({ "value": value }));

    let page = fx
        .call(KV_LIST, json!({ "prefix": "sync." }))
        .await
        .unwrap();
    assert_eq!(page["items"][0]["key"], "sync.state");
    assert!(page["items"][0].get("value").is_none());
    assert_eq!(page["next_cursor"], Value::Null);

    let deleted = fx
        .call(KV_DELETE, json!({ "key": "sync.state" }))
        .await
        .unwrap();
    assert_eq!(deleted, json!({ "deleted": true }));
    let again = fx
        .call(KV_DELETE, json!({ "key": "sync.state" }))
        .await
        .unwrap();
    assert_eq!(again, json!({ "deleted": false }));
}

#[tokio::test]
async fn bad_requests_report_specific_codes() {
    let fx = fixture(true);
    let bad_key = fx.call(KV_GET, json!({ "key": "a/b" })).await.unwrap_err();
    assert!(
        bad_key.starts_with(PLUGIN_WORKER_KV_KEY_INVALID),
        "{bad_key}"
    );
    let no_value = fx.call(KV_SET, json!({ "key": "a" })).await.unwrap_err();
    assert_eq!(no_value, param_required("value"));
    let bad_cursor = fx.call(KV_LIST, json!({ "cursor": 7 })).await.unwrap_err();
    assert_eq!(bad_cursor, param_required("cursor"));
    for params in [json!({ "prefix": "a/" }), json!({ "cursor": "a/b" })] {
        let error = fx.call(KV_LIST, params).await.unwrap_err();
        assert!(error.starts_with(PLUGIN_WORKER_KV_KEY_INVALID), "{error}");
    }
    let unknown = fx.call(UNKNOWN_KV_METHOD, json!({})).await.unwrap_err();
    assert_eq!(unknown, METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn oversized_value_reports_workspace_item_code() {
    let fx = fixture(true);
    let huge = "x".repeat(MAX_KV_ITEM_BYTES);
    let error = fx
        .call(KV_SET, json!({ "key": "big", "value": huge }))
        .await
        .unwrap_err();
    assert!(
        error.starts_with(workspace_codes::PLUGIN_WORKSPACE_KV_ITEM_TOO_LARGE),
        "{error}"
    );
    let got = fx.call(KV_GET, json!({ "key": "big" })).await.unwrap();
    assert_eq!(got, json!({ "value": null }));
}

#[test]
fn list_limit_defaults_and_clamps() {
    assert_eq!(list_limit(&json!({})), WORKER_KV_LIST_DEFAULT_LIMIT);
    assert_eq!(list_limit(&json!({ "limit": 0 })), 1);
    assert_eq!(list_limit(&json!({ "limit": 20 })), 20);
    assert_eq!(
        list_limit(&json!({ "limit": 100_000 })),
        WORKER_KV_LIST_MAX_LIMIT
    );
}
