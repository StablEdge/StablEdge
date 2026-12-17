//! 预览会话与同真实 id 正式插件的隔离：读写不到它的 KV / Blob、用量不计入，
//! 锚点行恒为墓碑，也借不到它的 Worker。夹具与共用常量来自父模块 `preview_storage_tests.rs`。

use super::*;
use crate::plugin::registry::STATUS_UNINSTALLED;

const OFFICIAL_VALUE: &str = r#"{"from":"official","padding":"0123456789"}"#;
const OFFICIAL_BLOB_ID: &str = "0123456789abcdef0123456789abcdef";
const OFFICIAL_BLOB_BYTES: &[u8] = b"official blob payload";
const PLUGIN_WORKER_BINDING_INVALID: &str = "PLUGIN_WORKER_BINDING_INVALID";
/// manifest `workers[].isolation` 的沙箱取值。
const SANDBOXED_ISOLATION: &str = "sandboxed_plugin";
/// 锚点清单的 Worker 声明被篡改后也不该让保留 id 调起 Worker。
const TAMPERED_WORKER_MANIFEST: &str = r#"{
    "schema_version": 3,
    "workers": [{
        "id": "main",
        "entrypoint": "payload/workers/main.js",
        "isolation": "dev_unrestricted",
        "resource_limits": { "memory_mb": 128, "cpu_percent": 10 }
    }]
}"#;

impl Fixture {
    /// 同真实 id 的正式插件：已启用，带一条同 key 的 KV 和一个 Blob。
    fn install_official_with_data(&self) {
        let conn = self.db();
        let manifest_json = serde_json::to_string(&manifest()).expect("manifest json");
        conn.execute(
            "INSERT INTO plugin_registry (
                 plugin_id, version, source, status, manifest_json, package_hash,
                 signature, permissions_json, installed_at, updated_at
             ) VALUES (?1, '1.0.0', 'test', 'enabled', ?2, '', '', '[]', 1, 1)",
            rusqlite::params![REAL_PLUGIN_ID, manifest_json],
        )
        .expect("official registry row");
        conn.execute(
            "INSERT INTO plugin_kv(plugin_id,workspace_id,key,value_json,size_bytes,updated_at) \
             VALUES(?1,?2,?3,?4,?5,1)",
            rusqlite::params![
                REAL_PLUGIN_ID,
                WORKSPACE_ID,
                KV_KEY,
                OFFICIAL_VALUE,
                OFFICIAL_VALUE.len() as i64
            ],
        )
        .expect("official kv");
        let path = crate::plugin::layout::plugin_blob_path(
            &self.service.blob_root(),
            REAL_PLUGIN_ID,
            OFFICIAL_BLOB_ID,
        )
        .expect("blob path");
        std::fs::create_dir_all(path.parent().expect("parent")).expect("blob dir");
        std::fs::write(&path, OFFICIAL_BLOB_BYTES).expect("blob file");
        conn.execute(
            "INSERT INTO plugin_blob(plugin_id,workspace_id,blob_id,media_type,filename,\
             size_bytes,created_at) VALUES(?1,?2,?3,'text/plain','payload.txt',?4,1)",
            rusqlite::params![
                REAL_PLUGIN_ID,
                WORKSPACE_ID,
                OFFICIAL_BLOB_ID,
                OFFICIAL_BLOB_BYTES.len() as i64
            ],
        )
        .expect("official blob row");
    }
}

#[test]
fn preview_never_reaches_the_official_plugin_data() {
    let fixture = fixture();
    fixture.install_official_with_data();
    fixture.binding.grant(&["storage.kv", "storage.blob"]);
    assert_eq!(fixture.kv_get().expect("kv get"), None);
    fixture.kv_set(PREVIEW_VALUE).expect("kv set");
    assert_eq!(
        fixture.kv_owners(),
        [STUDIO_PREVIEW_PLUGIN_ID, REAL_PLUGIN_ID]
    );
    assert!(matches!(
        fixture
            .service
            .blob_bytes_for_instance(&fixture.instance_id, OFFICIAL_BLOB_ID),
        Err(PluginWorkspaceError::NotFound)
    ));
    assert!(matches!(
        fixture.service.blob_import_bytes_for_plugin(
            &fixture.instance_id,
            Some(REAL_PLUGIN_ID),
            OFFICIAL_BLOB_BYTES,
            Some("payload.txt"),
            Some("text/plain"),
        ),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
    let usage = fixture
        .service
        .storage_usage(&fixture.instance_id)
        .expect("usage");
    assert_eq!(usage.kv_used_bytes, PREVIEW_VALUE.len() as u64);
    assert_eq!(usage.blob_used_bytes, 0);
}

#[test]
fn anchor_row_is_never_enabled() {
    let fixture = fixture();
    let anchor = fixture
        .service
        .registry
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("registry")
        .expect("anchor");
    assert_eq!(anchor.status, STATUS_UNINSTALLED);
    assert_ne!(anchor.status, "enabled");
}

/// 没有有效预览时保留 id 调不起 Worker：篡改过的锚点清单、别的服务签发的实例 id、
/// 已作废的登记都不行。
#[tokio::test]
async fn reserved_id_cannot_invoke_a_worker_without_a_live_preview() {
    use crate::plugin_worker::broker::tests::{
        open_worker_preview, preview_worker_manifest, preview_worker_request, test_broker,
        test_broker_with_workspace, test_caller,
    };
    use crate::plugin_worker::types::{
        WorkerCallerOrigin, WorkerExecutionPolicy, WorkerInvokeRequest,
    };

    let fixture = fixture();
    fixture
        .db()
        .execute(
            "UPDATE plugin_registry SET manifest_json=?1 WHERE plugin_id=?2",
            rusqlite::params![TAMPERED_WORKER_MANIFEST, STUDIO_PREVIEW_PLUGIN_ID],
        )
        .expect("tamper anchor manifest");
    let anchor_version: String = fixture
        .db()
        .query_row(
            "SELECT version FROM plugin_registry WHERE plugin_id=?1",
            [STUDIO_PREVIEW_PLUGIN_ID],
            |row| row.get(0),
        )
        .expect("anchor version");
    let mut caller = test_caller();
    caller.plugin_id = STUDIO_PREVIEW_PLUGIN_ID.to_owned();
    caller.plugin_version = anchor_version;
    // 界面发起、实例 id 也是一个预览会话的，但那个会话不在 broker 所用的服务里。
    caller.origin = WorkerCallerOrigin::Surface;
    caller.workspace_instance_id = Some(fixture.instance_id.clone());
    let broker = test_broker(fixture.root.path());
    let request = WorkerInvokeRequest {
        client_request_id: None,
        caller,
        service_id: None,
        method: "sample".into(),
        params_json: "{}".into(),
        policy: WorkerExecutionPolicy::Sandbox,
        timeout_ms: Some(100),
    };
    assert_eq!(
        broker.invoke(request).await.unwrap_err(),
        PLUGIN_WORKER_BINDING_INVALID
    );

    let revoked_root = tempfile::tempdir().expect("root");
    let (broker, workspace) = test_broker_with_workspace(revoked_root.path());
    let manifest = preview_worker_manifest(REAL_PLUGIN_ID, SANDBOXED_ISOLATION);
    let (binding, instance_id) = open_worker_preview(&workspace, revoked_root.path(), manifest);
    binding.revoke();
    let request = preview_worker_request(&instance_id, WorkerExecutionPolicy::Sandbox);
    assert_eq!(
        broker.invoke(request).await.unwrap_err(),
        PLUGIN_WORKER_BINDING_INVALID
    );
}

/// 预览会话从界面发起能调起预览包里的 Worker：走完全部校验，停在选运行时
/// （入口扩展名不受支持），不真的拉起进程。
#[tokio::test]
async fn surface_preview_session_can_invoke_a_worker() {
    use crate::plugin_worker::broker::tests::{
        open_worker_preview, preview_worker_manifest, preview_worker_request,
        test_broker_with_workspace, RUNTIME_UNSUPPORTED,
    };
    use crate::plugin_worker::types::WorkerExecutionPolicy;

    let root = tempfile::tempdir().expect("root");
    let (broker, workspace) = test_broker_with_workspace(root.path());
    anchor_preview_at(root.path()).expect("anchor");
    let manifest = preview_worker_manifest(REAL_PLUGIN_ID, SANDBOXED_ISOLATION);
    let (_binding, instance_id) = open_worker_preview(&workspace, root.path(), manifest);
    let request = preview_worker_request(&instance_id, WorkerExecutionPolicy::Sandbox);
    assert_eq!(
        broker.invoke(request).await.unwrap_err(),
        RUNTIME_UNSUPPORTED
    );
}
