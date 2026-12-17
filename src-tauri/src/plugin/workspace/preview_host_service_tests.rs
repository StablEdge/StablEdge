//! 预览界面调宿主服务的判定（`preview_host_service.rs`）：不带实例 id、实例 id 属于别的会话、
//! 登记里没授予、只声明给 Worker、预览已结束都被拒；正式插件（同真实 id、乃至保留 id 名下）
//! 的宿主授权对预览不生效；授予后能用，`net.local` 也只看登记。

use std::sync::Arc;

use crate::plugin::host_permissions::HOST_WORKER_ID;
use crate::plugin::manifest::PluginManifest;
use crate::storage::db::user_schema::open_user_db;

use super::*;

const REAL_PLUGIN_ID: &str = "com.example.preview-host";
const MAIN_WORKER: &str = "main";
const PREVIEW_UI_PORT: u16 = 43_213;
const PREVIEW_PACKAGE_DIR: &str = "preview-package";
const UNKNOWN_INSTANCE_ID: &str = "not-a-preview-instance";
const UNKNOWN_SERVICE_ID: &str = "host.unknown";
const UNKNOWN_METHOD: &str = "unknown";

struct Fixture {
    root: tempfile::TempDir,
    service: PluginWorkspaceService,
    binding: Arc<PreviewBinding>,
    instance_id: String,
}

/// 预览包 manifest：`net.fetch` / `net.local` 声明给界面，`system.metrics.read` 声明给
/// `metrics_worker`（传 [`HOST_WORKER_ID`] 即声明给界面）。
fn manifest(metrics_worker: &str) -> PluginManifest {
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": REAL_PLUGIN_ID,
        "name": "Preview Host",
        "version": "1.0.0",
        "minimum_app_version": "0.4.0",
        "capabilities": ["ui.workspace"],
        "workspaces": [{
            "id": "main",
            "title": "Preview Host",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor"
        }],
        "requested_permissions": [
            { "permission": HOST_PERMISSION_NET_FETCH, "worker": HOST_WORKER_ID },
            { "permission": HOST_PERMISSION_NET_LOCAL, "worker": HOST_WORKER_ID },
            { "permission": HOST_PERMISSION_SYSTEM_METRICS_READ, "worker": metrics_worker }
        ],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

fn fixture(metrics_worker: &str) -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let user_root = root.path().to_path_buf();
    let service = PluginWorkspaceService::new(
        user_root.join(crate::state::paths::PLUGIN),
        user_root.join(crate::state::paths::PLUGINDATA),
        user_root.clone(),
    );
    let package_root = user_root.join(PREVIEW_PACKAGE_DIR);
    let manifest = manifest(metrics_worker);
    let binding = Arc::new(PreviewBinding::new(
        manifest.clone(),
        package_root.clone(),
        user_root,
        service.preview_data_root(),
    ));
    let session = service
        .open_preview(&manifest, package_root, binding.clone(), PREVIEW_UI_PORT)
        .expect("preview session");
    Fixture {
        instance_id: session.instance_id,
        root,
        service,
        binding,
    }
}

impl Fixture {
    fn authorize(
        &self,
        service_id: &str,
        method: &str,
    ) -> Result<PreviewHostCall, SerializableError> {
        self.service
            .authorize_preview_host_service(Some(&self.instance_id), service_id, method)
    }

    fn metrics(&self) -> Result<PreviewHostCall, SerializableError> {
        self.authorize(SYSTEM_METRICS_SERVICE_ID, SYSTEM_METRICS_METHOD_SAMPLE)
    }

    fn fetch(&self) -> Result<PreviewHostCall, SerializableError> {
        self.authorize(host_net::SERVICE_ID, host_net::METHOD_FETCH)
    }

    fn fetch_call(&self, allow_local: bool) -> PreviewHostCall {
        PreviewHostCall::NetFetch {
            instance_id: self.instance_id.clone(),
            policy: NetTargetPolicy::from_local_grant(allow_local),
        }
    }

    /// 已启用的同真实 id 正式插件，界面权限全部授予；保留 id 名下也写一份同样的授权行。
    fn install_official_with_host_grants(&self) {
        let conn = open_user_db(self.root.path()).expect("db");
        let manifest_json = serde_json::to_string(&manifest(HOST_WORKER_ID)).expect("json");
        conn.execute(
            "INSERT INTO plugin_registry (
                 plugin_id, version, source, status, manifest_json, package_hash,
                 signature, permissions_json, installed_at, updated_at
             ) VALUES (?1, '1.0.0', 'test', 'enabled', ?2, 'hash', 'sig', '[]', 1, 1)",
            rusqlite::params![REAL_PLUGIN_ID, manifest_json],
        )
        .expect("official registry row");
        for plugin_id in [REAL_PLUGIN_ID, STUDIO_PREVIEW_PLUGIN_ID] {
            for permission in [
                HOST_PERMISSION_NET_FETCH,
                HOST_PERMISSION_NET_LOCAL,
                HOST_PERMISSION_SYSTEM_METRICS_READ,
            ] {
                conn.execute(
                    "INSERT INTO plugin_worker_grant (
                         plugin_id, worker_id, permission, scope_id, policy, granted,
                         granted_at, revoked_at
                     ) VALUES (?1, ?2, ?3, '', 'sandbox', 1, 1, NULL)",
                    rusqlite::params![plugin_id, HOST_WORKER_ID, permission],
                )
                .expect("host grant row");
            }
        }
    }
}

fn denied_code(result: Result<PreviewHostCall, SerializableError>) -> String {
    result.expect_err("denied").code
}

#[test]
fn missing_or_foreign_instance_is_denied() {
    let fixture = fixture(HOST_WORKER_ID);
    fixture
        .binding
        .grant(&[HOST_PERMISSION_SYSTEM_METRICS_READ]);
    for instance_id in [None, Some(UNKNOWN_INSTANCE_ID)] {
        let result = fixture.service.authorize_preview_host_service(
            instance_id,
            SYSTEM_METRICS_SERVICE_ID,
            SYSTEM_METRICS_METHOD_SAMPLE,
        );
        assert_eq!(denied_code(result), PLUGIN_HOST_SERVICE_DENIED);
    }
    // 同一个实例 id，但会话不是预览会话（普通插件界面）。
    {
        let mut sessions = fixture.service.sessions.write().expect("sessions");
        for record in sessions.values_mut() {
            record.preview_source = None;
        }
    }
    assert_eq!(denied_code(fixture.metrics()), PLUGIN_HOST_SERVICE_DENIED);
}

#[test]
fn capability_not_granted_in_the_binding_is_denied() {
    let fixture = fixture(HOST_WORKER_ID);
    assert_eq!(denied_code(fixture.metrics()), PLUGIN_HOST_SERVICE_DENIED);
    assert_eq!(denied_code(fixture.fetch()), PLUGIN_HOST_SERVICE_DENIED);
    fixture.binding.grant(&[HOST_PERMISSION_NET_LOCAL]);
    assert_eq!(denied_code(fixture.fetch()), PLUGIN_HOST_SERVICE_DENIED);
}

#[test]
fn granted_capabilities_are_allowed_and_net_local_follows_the_binding() {
    let fixture = fixture(HOST_WORKER_ID);
    fixture
        .binding
        .grant(&[HOST_PERMISSION_SYSTEM_METRICS_READ]);
    assert_eq!(
        fixture.metrics().unwrap(),
        PreviewHostCall::SystemMetricsSample
    );
    fixture.binding.grant(&[HOST_PERMISSION_NET_FETCH]);
    assert_eq!(fixture.fetch().unwrap(), fixture.fetch_call(false));
    fixture.binding.grant(&[HOST_PERMISSION_NET_LOCAL]);
    assert_eq!(fixture.fetch().unwrap(), fixture.fetch_call(true));
}

#[test]
fn capability_declared_only_for_a_worker_stays_closed_to_the_surface() {
    let fixture = fixture(MAIN_WORKER);
    fixture
        .binding
        .grant(&[HOST_PERMISSION_SYSTEM_METRICS_READ]);
    assert!(fixture.binding.allows(HOST_PERMISSION_SYSTEM_METRICS_READ));
    assert_eq!(denied_code(fixture.metrics()), PLUGIN_HOST_SERVICE_DENIED);
}

#[test]
fn official_host_grants_do_not_apply_to_the_preview() {
    let fixture = fixture(HOST_WORKER_ID);
    fixture.install_official_with_host_grants();
    // 对照：同样的授权行对正式插件本身是生效的。
    assert!(fixture
        .service
        .registry
        .host_permission_granted(REAL_PLUGIN_ID, HOST_PERMISSION_SYSTEM_METRICS_READ)
        .expect("official grant"));
    assert_eq!(denied_code(fixture.metrics()), PLUGIN_HOST_SERVICE_DENIED);
    assert_eq!(denied_code(fixture.fetch()), PLUGIN_HOST_SERVICE_DENIED);
    // 只授予 net.fetch：正式插件与保留 id 名下的 net.local 授权也不会让预览放行本机地址。
    fixture.binding.grant(&[HOST_PERMISSION_NET_FETCH]);
    assert_eq!(fixture.fetch().unwrap(), fixture.fetch_call(false));
}

#[test]
fn ended_preview_is_denied() {
    let revoked = fixture(HOST_WORKER_ID);
    revoked
        .binding
        .grant(&[HOST_PERMISSION_SYSTEM_METRICS_READ]);
    assert!(revoked.metrics().is_ok());
    revoked.binding.revoke();
    assert_eq!(denied_code(revoked.metrics()), PLUGIN_HOST_SERVICE_DENIED);

    let closed = fixture(HOST_WORKER_ID);
    closed.binding.grant(&[HOST_PERMISSION_SYSTEM_METRICS_READ]);
    closed.service.close(&closed.instance_id);
    assert_eq!(denied_code(closed.metrics()), PLUGIN_HOST_SERVICE_DENIED);
}

#[test]
fn unknown_service_or_method_is_not_found() {
    let fixture = fixture(HOST_WORKER_ID);
    fixture.binding.grant(&[
        HOST_PERMISSION_SYSTEM_METRICS_READ,
        HOST_PERMISSION_NET_FETCH,
    ]);
    for (service_id, method) in [
        (UNKNOWN_SERVICE_ID, SYSTEM_METRICS_METHOD_SAMPLE),
        (SYSTEM_METRICS_SERVICE_ID, UNKNOWN_METHOD),
        (host_net::SERVICE_ID, UNKNOWN_METHOD),
    ] {
        assert_eq!(
            denied_code(fixture.authorize(service_id, method)),
            PLUGIN_HOST_SERVICE_NOT_FOUND
        );
    }
}

#[test]
fn preview_sessions_are_routed_to_the_preview_branch() {
    let fixture = fixture(HOST_WORKER_ID);
    let service = &fixture.service;
    let instance_id = Some(fixture.instance_id.as_str());
    assert!(service.routes_to_studio_preview(STUDIO_PREVIEW_PLUGIN_ID, None));
    // 预览界面冒用真实 id 也走预览分支，借不到正式插件的宿主授权。
    assert!(service.routes_to_studio_preview(REAL_PLUGIN_ID, instance_id));
    fixture.binding.revoke();
    assert!(service.routes_to_studio_preview(REAL_PLUGIN_ID, instance_id));
    assert!(!service.routes_to_studio_preview(REAL_PLUGIN_ID, Some(UNKNOWN_INSTANCE_ID)));
    assert!(!service.routes_to_studio_preview(REAL_PLUGIN_ID, None));
}
