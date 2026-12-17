use std::time::Duration;

use super::*;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::workspace::{PluginWorkspaceService, PreviewBinding};
use crate::plugin_worker::types::{WorkerCaller, WorkerCallerOrigin};

/// 预览包的真实版本；与预览锚点行的版本不同，用来锁住「调用方版本取预览包」。
pub(crate) const PREVIEW_VERSION: &str = "1.2.3";
pub(crate) const PREVIEW_METHOD: &str = "sample";
pub(crate) const PREVIEW_HOST_ONLY_METHOD: &str = "control.status";
/// 扩展名不受支持的入口：校验全部通过后在选运行时处停下（返回
/// [`RUNTIME_UNSUPPORTED`]），用例不真的拉起进程。
pub(crate) const UNSPAWNABLE_ENTRYPOINT: &str = "payload/workers/main.wasm";
pub(crate) const RUNTIME_UNSUPPORTED: &str = "PLUGIN_WORKER_RUNTIME_UNSUPPORTED";
const PREVIEW_PACKAGE_DIR: &str = "preview-package";
const PREVIEW_UI_PORT: u16 = 43_212;

#[tokio::test]
async fn clear_sessions_revokes_account_capabilities() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    let tokens = broker.tokens().clone();
    let caller = test_caller();
    let token = tokens
        .issue_file(
            &caller,
            root.path().to_path_buf(),
            Duration::from_secs(60),
            1024,
            0,
        )
        .await
        .unwrap();

    broker.clear_sessions().await;

    assert_eq!(
        tokens
            .stat_file(&caller, &token, "missing.txt")
            .await
            .unwrap_err(),
        "PLUGIN_WORKER_FILE_TOKEN_INVALID"
    );
    assert!(broker.inflight.lock().await.is_empty());
}

const LOCAL_WORKER_MANIFEST: &str = r#"{
    "schema_version": 3,
    "workers": [{
        "id": "main",
        "entrypoint": "payload/workers/main.js",
        "isolation": "dev_unrestricted",
        "resource_limits": { "memory_mb": 128, "cpu_percent": 10 }
    }]
}"#;

/// 与 `plugin_worker_grant_policy` 命令相同的 upsert：撤销是 granted=0 + revoked_at。
fn write_unrestricted_grant(root: &std::path::Path, granted: bool) {
    let conn = open_user_db(root).unwrap();
    let now = chrono::Utc::now().timestamp_millis();
    conn.execute(
        "INSERT INTO plugin_worker_grant (
            plugin_id, worker_id, permission, scope_id, policy, granted, granted_at, revoked_at
         ) VALUES ('example.plugin', 'main', 'execution_policy', '', 'unrestricted', ?1, ?2, ?3)
         ON CONFLICT(plugin_id, worker_id, permission, scope_id) DO UPDATE SET
            policy=excluded.policy, granted=excluded.granted,
            granted_at=excluded.granted_at, revoked_at=excluded.revoked_at",
        rusqlite::params![i64::from(granted), now, (!granted).then_some(now)],
    )
    .unwrap();
}

#[tokio::test]
async fn revoked_unrestricted_grant_denies_the_next_invoke() {
    let root = tempfile::tempdir().unwrap();
    let broker = test_broker(root.path());
    open_user_db(root.path())
        .unwrap()
        .execute(
            "INSERT INTO plugin_registry (
                plugin_id, version, source, status, manifest_json, package_hash,
                signature, permissions_json, installed_at, updated_at
             ) VALUES ('example.plugin','1.0.0','test','enabled',?1,'hash','sig','[]',1,1)",
            [LOCAL_WORKER_MANIFEST],
        )
        .unwrap();
    let request = WorkerInvokeRequest {
        client_request_id: None,
        caller: test_caller(),
        service_id: None,
        method: "sample".into(),
        params_json: "{}".into(),
        policy: WorkerExecutionPolicy::Unrestricted,
        timeout_ms: Some(100),
    };
    write_unrestricted_grant(root.path(), true);
    assert!(broker.policy_granted(&request).unwrap());

    write_unrestricted_grant(root.path(), false);

    assert!(!broker.policy_granted(&request).unwrap());
    assert_eq!(
        broker.invoke(request).await.unwrap_err(),
        "PLUGIN_WORKER_POLICY_DENIED"
    );
}

pub(crate) fn test_broker(root: &std::path::Path) -> HostWorkerBroker {
    test_broker_with_workspace(root).0
}

/// 同 [`test_broker`]，另把 manager 持有的界面会话服务交给调用方：预览用例在它上面开预览会话，
/// broker 的预览分支才查得到登记。
pub(crate) fn test_broker_with_workspace(
    root: &std::path::Path,
) -> (HostWorkerBroker, Arc<PluginWorkspaceService>) {
    let scope = test_scope(root);
    let workspace = Arc::new(PluginWorkspaceService::for_account_scope(scope.clone()));
    let tokens = Arc::new(WorkerTokenBroker::default());
    let keyring = Arc::new(crate::security::keyring::ApiKeyStore::new(
        "stabledge-test-worker-broker".to_owned(),
    ));
    let global = Arc::new(GlobalWorkerManager::new_scoped(
        scope.clone(),
        root.to_path_buf(),
        tokens.clone(),
        keyring.clone(),
        Arc::new(crate::plugin::oauth::PluginOAuthBroker::new(
            keyring,
            scope.clone(),
        )),
        workspace.clone(),
    ));
    (
        HostWorkerBroker::new_scoped(scope, global, tokens),
        workspace,
    )
}

/// 预览包的 v3 manifest（真实 id `preview_plugin_id`、版本 [`PREVIEW_VERSION`]）：一个界面
/// Workspace，一个 Worker `main`（isolation 可换），入口是 [`UNSPAWNABLE_ENTRYPOINT`]。
pub(crate) fn preview_worker_manifest(preview_plugin_id: &str, isolation: &str) -> PluginManifest {
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": preview_plugin_id,
        "name": "Preview Worker",
        "version": PREVIEW_VERSION,
        "minimum_app_version": "0.4.0",
        "capabilities": ["ui.workspace"],
        "workspaces": [{
            "id": "main",
            "title": "Preview Worker",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor"
        }],
        "workers": [{
            "id": "main",
            "entrypoint": UNSPAWNABLE_ENTRYPOINT,
            "protocol_version": "2.0",
            "isolation": isolation,
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 },
            "host_only_methods": [PREVIEW_HOST_ONLY_METHOD]
        }],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("preview manifest")
}

/// 在 `workspace` 上开一个预览会话：登记的包目录是 `root/preview-package`。
/// 返回登记与预览会话的实例 id。
pub(crate) fn open_worker_preview(
    workspace: &PluginWorkspaceService,
    root: &std::path::Path,
    manifest: PluginManifest,
) -> (Arc<PreviewBinding>, String) {
    let package_root = root.join(PREVIEW_PACKAGE_DIR);
    let binding = Arc::new(PreviewBinding::new(
        manifest.clone(),
        package_root.clone(),
        root.to_path_buf(),
        workspace.preview_data_root(),
    ));
    let session = workspace
        .open_preview(&manifest, package_root, binding.clone(), PREVIEW_UI_PORT)
        .expect("preview session");
    (binding, session.instance_id)
}

/// 从预览界面发起的调用：保留 id、预览包真实版本、预览会话的实例 id。
pub(crate) fn preview_worker_request(
    instance_id: &str,
    policy: WorkerExecutionPolicy,
) -> WorkerInvokeRequest {
    let mut caller = test_caller();
    caller.plugin_id = STUDIO_PREVIEW_PLUGIN_ID.to_owned();
    caller.plugin_version = PREVIEW_VERSION.to_owned();
    caller.workspace_id = Some("main".to_owned());
    caller.workspace_instance_id = Some(instance_id.to_owned());
    caller.origin = WorkerCallerOrigin::Surface;
    WorkerInvokeRequest {
        client_request_id: None,
        caller,
        service_id: None,
        method: PREVIEW_METHOD.to_owned(),
        params_json: "{}".to_owned(),
        policy,
        timeout_ms: Some(100),
    }
}

fn test_scope(root: &std::path::Path) -> Arc<AccountScope> {
    Arc::new(AccountScope::new(crate::state::AccountScopeSnapshot {
        tenant_id: "tenant-a".into(),
        user_id: "user-a".into(),
        user_hash: "hash-a".into(),
        user_root: root.to_path_buf(),
        ..Default::default()
    }))
}

pub(crate) fn test_caller() -> WorkerCaller {
    WorkerCaller {
        plugin_id: "example.plugin".into(),
        plugin_version: "1.0.0".into(),
        worker_id: "main".into(),
        worker_instance_id: "main-instance".into(),
        workspace_id: Some("workspace-a".into()),
        workspace_instance_id: Some("workspace-instance-a".into()),
        snapshot_version: None,
        skill_name: None,
        thread_id: None,
        stream_id: None,
        user_id: Some("user-a".into()),
        origin: Default::default(),
    }
}
