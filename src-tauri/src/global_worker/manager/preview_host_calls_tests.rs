//! Worker 宿主调用的工作室预览分支（`preview_host_calls.rs`）：登记里授予、且声明给该
//! Worker 的权限能用；没授予、只声明给别的 Worker、版本或实例对不上的被拒。授权不继承、
//! 预览结束与 `host.schedule.*` 的拒绝类用例在 `preview_host_calls_deny_tests.rs`，
//! 两个文件共用本文件的常量与夹具。

use serde_json::json;

use crate::plugin::generated_worker_protocol::methods::{
    HOST_BLOB_DELETE, HOST_KV_GET, HOST_KV_SET, HOST_SCHEDULE_PAUSE, HOST_SCHEDULE_REMOVE,
    HOST_SCHEDULE_UPSERT,
};
use crate::plugin::host_permissions::{
    HOST_PERMISSION_NET_FETCH, HOST_PERMISSION_NET_LOCAL, PERMISSION_STORAGE_BLOB,
    PERMISSION_STORAGE_KV,
};
use crate::plugin::registry_preview_anchor::anchor_preview_at;
use crate::plugin_worker::token::WorkerTokenBroker;
use crate::plugin_worker::types::WorkerCallerOrigin;
use crate::storage::db::user_schema::open_user_db;

use super::super::host_calls::dispatch_host_request;
use super::super::rpc::WorkerHostRequest;
use super::super::tests::scoped_manager;
use super::*;

pub(super) const REAL_PLUGIN_ID: &str = "com.example.preview-worker-host";
const PREVIEW_VERSION: &str = "1.2.3";
const OTHER_VERSION: &str = "9.9.9";
const MAIN_WORKER: &str = "main";
const OTHER_WORKER: &str = "other";
const PREVIEW_UI_PORT: u16 = 43_214;
const PREVIEW_PACKAGE_DIR: &str = "preview-package";
const WORKER_INSTANCE_ID: &str = "worker-instance";
const UNKNOWN_INSTANCE_ID: &str = "not-a-preview-instance";
const UNKNOWN_BLOB_ID: &str = "0123456789abcdef0123456789abcdef";
pub(super) const TRIGGER_ID: &str = "on-startup";
const JSONRPC_VERSION: &str = "2.0";
const REQUEST_ID: &str = "1";
pub(super) const PERMISSION_DENIED: &str = "PLUGIN_WORKER_PERMISSION_DENIED";
const BLOB_NOT_FOUND: &str = "PLUGIN_WORKER_BLOB_NOT_FOUND";
pub(super) const SCHEDULE_METHODS: [&str; 3] = [
    HOST_SCHEDULE_UPSERT,
    HOST_SCHEDULE_REMOVE,
    HOST_SCHEDULE_PAUSE,
];

/// 预览包 manifest：`storage.blob` / `storage.kv` / `net.fetch` 声明给 `main`，`net.local` 只声明给 `other`；
/// 另声明一个 `main` 的启动触发器，保留 id 有注册行时调度器本会接受它。
fn preview_manifest() -> PluginManifest {
    let worker = |id: &str| {
        json!({
            "id": id,
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 }
        })
    };
    serde_json::from_value(json!({
        "schema_version": 3,
        "plugin_id": REAL_PLUGIN_ID,
        "name": "Preview Worker Host",
        "version": PREVIEW_VERSION,
        "minimum_app_version": "0.4.5",
        "capabilities": ["ui.workspace"],
        "workspaces": [{
            "id": "main",
            "title": "Preview Worker Host",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor"
        }],
        "workers": [worker(MAIN_WORKER), worker(OTHER_WORKER)],
        "requested_permissions": [
            { "permission": PERMISSION_STORAGE_BLOB, "worker": MAIN_WORKER },
            { "permission": PERMISSION_STORAGE_KV, "worker": MAIN_WORKER },
            { "permission": HOST_PERMISSION_NET_FETCH, "worker": MAIN_WORKER },
            { "permission": HOST_PERMISSION_NET_LOCAL, "worker": OTHER_WORKER }
        ],
        "triggers": [{
            "id": TRIGGER_ID,
            "kind": "startup",
            "worker": MAIN_WORKER,
            "operation": "tick",
            "catch_up": "skip"
        }],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("preview manifest")
}

pub(super) struct Fixture {
    root: tempfile::TempDir,
    pub(super) manager: GlobalWorkerManager,
    pub(super) binding: Arc<PreviewBinding>,
    pub(super) instance_id: String,
}

pub(super) fn fixture() -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let manager = scoped_manager(root.path());
    let package_root = root.path().join(PREVIEW_PACKAGE_DIR);
    let manifest = preview_manifest();
    let workspace = manager.workspace();
    let binding = Arc::new(PreviewBinding::new(
        manifest.clone(),
        package_root.clone(),
        root.path().to_path_buf(),
        workspace.preview_data_root(),
    ));
    let session = workspace
        .open_preview(&manifest, package_root, binding.clone(), PREVIEW_UI_PORT)
        .expect("preview session");
    Fixture {
        instance_id: session.instance_id,
        root,
        manager,
        binding,
    }
}

impl Fixture {
    /// 预览界面拉起的 `main` Worker：保留 id、预览包真实版本、带预览实例 id。
    pub(super) fn preview_caller(&self) -> WorkerCaller {
        WorkerCaller {
            plugin_id: STUDIO_PREVIEW_PLUGIN_ID.to_owned(),
            plugin_version: PREVIEW_VERSION.to_owned(),
            worker_id: MAIN_WORKER.to_owned(),
            worker_instance_id: WORKER_INSTANCE_ID.to_owned(),
            workspace_id: None,
            workspace_instance_id: Some(self.instance_id.clone()),
            snapshot_version: None,
            skill_name: None,
            thread_id: None,
            stream_id: None,
            user_id: None,
            origin: WorkerCallerOrigin::Surface,
        }
    }

    /// 同一个 Worker 发起、但不带实例 id 的调用：按当前预览取登记。
    pub(super) fn caller_without_instance(&self) -> WorkerCaller {
        WorkerCaller {
            workspace_instance_id: None,
            ..self.preview_caller()
        }
    }

    pub(super) fn granted(&self, caller: &WorkerCaller, permission: &str) -> bool {
        permission_granted(&self.manager, caller, permission).expect("permission lookup")
    }

    /// 已启用的注册行，manifest 与预览包相同（含触发器声明）。
    pub(super) fn install_registry_row(&self, plugin_id: &str) {
        let conn = open_user_db(self.root.path()).expect("db");
        let manifest_json = serde_json::to_string(&preview_manifest()).expect("json");
        conn.execute(
            "INSERT INTO plugin_registry (
                 plugin_id, version, source, status, manifest_json, package_hash,
                 signature, permissions_json, installed_at, updated_at
             ) VALUES (?1, ?2, 'test', 'enabled', ?3, 'hash', 'sig', '[]', 1, 1)",
            rusqlite::params![plugin_id, PREVIEW_VERSION, manifest_json],
        )
        .expect("registry row");
    }

    /// 与 Worker 授权页写入的同一种行：`main` 拿到全部三项权限。
    pub(super) fn insert_worker_grants(&self, plugin_id: &str) {
        let conn = open_user_db(self.root.path()).expect("db");
        for permission in [
            PERMISSION_STORAGE_BLOB,
            HOST_PERMISSION_NET_FETCH,
            HOST_PERMISSION_NET_LOCAL,
        ] {
            conn.execute(
                "INSERT INTO plugin_worker_grant (
                     plugin_id, worker_id, permission, scope_id, policy, granted, granted_at
                 ) VALUES (?1, ?2, ?3, '{}', 'sandbox', 1, 0)",
                rusqlite::params![plugin_id, MAIN_WORKER, permission],
            )
            .expect("worker grant row");
        }
    }

    pub(super) fn schedule_rows(&self) -> i64 {
        let conn = open_user_db(self.root.path()).expect("db");
        conn.query_row("SELECT COUNT(*) FROM plugin_schedule", [], |row| row.get(0))
            .expect("schedule count")
    }
}

pub(super) async fn dispatch(
    manager: &GlobalWorkerManager,
    caller: &WorkerCaller,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let request = WorkerHostRequest {
        jsonrpc: JSONRPC_VERSION.to_owned(),
        id: Some(REQUEST_ID.to_owned()),
        method: method.to_owned(),
        params,
    };
    let tokens = WorkerTokenBroker::default();
    dispatch_host_request(Some((&tokens, caller, manager, false)), &request).await
}

pub(super) async fn delete_unknown_blob(fixture: &Fixture, caller: &WorkerCaller) -> String {
    dispatch(
        &fixture.manager,
        caller,
        HOST_BLOB_DELETE,
        json!({ "blob_id": UNKNOWN_BLOB_ID }),
    )
    .await
    .expect_err("unknown blob")
}

#[tokio::test]
async fn permission_granted_in_the_binding_is_usable() {
    let fixture = fixture();
    fixture.binding.grant(&[PERMISSION_STORAGE_BLOB]);
    assert!(fixture.granted(&fixture.preview_caller(), PERMISSION_STORAGE_BLOB));
    assert!(fixture.granted(&fixture.caller_without_instance(), PERMISSION_STORAGE_BLOB));
    // 经宿主分发：过了权限这一关，失败在「Blob 不存在」而不是权限拒绝。
    let error = delete_unknown_blob(&fixture, &fixture.preview_caller()).await;
    assert!(error.starts_with(BLOB_NOT_FOUND), "{error}");
}

#[tokio::test]
async fn ungranted_or_mismatched_permission_is_denied() {
    let fixture = fixture();
    let main = fixture.preview_caller();
    assert!(!fixture.granted(&main, PERMISSION_STORAGE_BLOB));
    assert_eq!(
        delete_unknown_blob(&fixture, &main).await,
        PERMISSION_DENIED
    );

    // net.local 只声明给 other：登记里授予了，main 仍然拿不到。
    fixture.binding.grant(&[HOST_PERMISSION_NET_LOCAL]);
    assert!(!fixture.granted(&main, HOST_PERMISSION_NET_LOCAL));
    let other = WorkerCaller {
        worker_id: OTHER_WORKER.to_owned(),
        ..fixture.preview_caller()
    };
    assert!(fixture.granted(&other, HOST_PERMISSION_NET_LOCAL));

    fixture.binding.grant(&[PERMISSION_STORAGE_BLOB]);
    let wrong_version = WorkerCaller {
        plugin_version: OTHER_VERSION.to_owned(),
        ..fixture.preview_caller()
    };
    let foreign_instance = WorkerCaller {
        workspace_instance_id: Some(UNKNOWN_INSTANCE_ID.to_owned()),
        ..fixture.preview_caller()
    };
    assert!(!fixture.granted(&wrong_version, PERMISSION_STORAGE_BLOB));
    assert!(!fixture.granted(&foreign_instance, PERMISSION_STORAGE_BLOB));
}

/// 预览 Worker 的 `host.kv.*` 只认登记：没授予时拒绝，授予后以保留 id 存取。
#[tokio::test]
async fn preview_worker_kv_follows_the_binding() {
    let fixture = fixture();
    anchor_preview_at(fixture.root.path()).expect("anchor");
    let main = fixture.preview_caller();
    let set = json!({ "key": "draft", "value": { "n": 1 } });
    let denied = dispatch(&fixture.manager, &main, HOST_KV_SET, set.clone()).await;
    assert_eq!(denied.unwrap_err(), PERMISSION_DENIED);

    fixture.binding.grant(&[PERMISSION_STORAGE_KV]);
    dispatch(&fixture.manager, &main, HOST_KV_SET, set)
        .await
        .expect("set");
    let got = dispatch(
        &fixture.manager,
        &main,
        HOST_KV_GET,
        json!({ "key": "draft" }),
    )
    .await
    .expect("get");
    assert_eq!(got, json!({ "value": { "n": 1 } }));
}
