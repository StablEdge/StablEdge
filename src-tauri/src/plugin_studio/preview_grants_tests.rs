//! 预览默认授予（8-1）：授予 = 正式安装会给的（可选项按已同意算）∩ 预览支持名单。
//! 界面侧工作区类权限与正式安装的 replace_workspace_permissions_tx 同一口径，不看 `worker`；
//! 宿主类权限只认 `worker: "host"`。这里直接开预览会话（不经打包），manifest 不过安装校验。

use std::sync::Arc;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::*;
use crate::plugin::codes::PLUGIN_HOST_SERVICE_DENIED;
use crate::plugin::host_net;
use crate::plugin::host_permissions::HOST_WORKER_ID;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::registry_permissions::PERMISSION_UI_WINDOW;
use crate::plugin::registry_preview_anchor::anchor_preview_at;
use crate::plugin::workspace::{
    surface_declares, PluginWorkspaceError, PluginWorkspaceKvRequest, PluginWorkspaceKvSetRequest,
    PluginWorkspaceService, PreviewHostCall,
};

const REAL_PLUGIN_ID: &str = "com.example.preview-grants";
const WORKER_ID: &str = "main";
const SURFACE_WORKSPACE: &str = "main";
/// 只被 `windows[]` 引用的另一个 workspace；预览界面开的是 [`SURFACE_WORKSPACE`]。
const WINDOW_WORKSPACE: &str = "side";
const KV_KEY: &str = "draft";
const KV_VALUE: &str = r#"{"from":"preview"}"#;
const PREVIEW_PORT: u16 = 43_211;
const UI_WORKSPACE: &str = "ui.workspace";
/// 声明了但不在预览支持名单里的权限。
const UNSUPPORTED: &[&str] = &[
    "runtime.ai",
    "files.dialog",
    "editor.write_document",
    "agent.capture",
    "fs.source.read",
    "service.invoke",
];

struct Fixture {
    root: TempDir,
    service: PluginWorkspaceService,
    binding: Arc<PreviewBinding>,
    instance_id: String,
    granted: Vec<String>,
}

fn request(permission: &str, worker: &str) -> Value {
    json!({ "permission": permission, "worker": worker })
}

fn workspace(id: &str) -> Value {
    json!({
        "id": id,
        "title": "Preview Grants",
        "entrypoint": "payload/ui/index.html",
        "bridge_version": "1.0",
        "allowed_placements": ["replace_editor"],
        "default_placement": "replace_editor"
    })
}

/// 预览包的 v3 manifest：界面开在 [`SURFACE_WORKSPACE`]，唯一的窗口锚在 [`WINDOW_WORKSPACE`]。
fn manifest(requested: Vec<Value>) -> PluginManifest {
    serde_json::from_value(json!({
        "schema_version": 3,
        "plugin_id": REAL_PLUGIN_ID,
        "name": "Preview Grants",
        "version": "1.0.0",
        "minimum_app_version": "0.4.0",
        "contributions": {
            "workspaces": [workspace(SURFACE_WORKSPACE), workspace(WINDOW_WORKSPACE)],
            "windows": [{
                "id": "float",
                "title": "Float",
                "workspace": WINDOW_WORKSPACE,
                "size": { "width": 400, "height": 300 }
            }]
        },
        "workers": [{
            "id": WORKER_ID,
            "entrypoint": "payload/workers/main.js",
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 }
        }],
        "requested_permissions": requested,
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("preview manifest")
}

fn open(requested: Vec<Value>) -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let user_root = root.path().to_path_buf();
    let service = PluginWorkspaceService::new(
        user_root.join("plugin"),
        user_root.join("plugindata"),
        user_root.clone(),
    );
    let manifest = manifest(requested);
    let package_root = user_root.join("preview-package");
    let binding = Arc::new(PreviewBinding::new(
        manifest.clone(),
        package_root.clone(),
        user_root.clone(),
        service.preview_data_root(),
    ));
    let session = service
        .open_preview(&manifest, package_root, binding.clone(), PREVIEW_PORT)
        .expect("preview session");
    assert_eq!(session.workspace_id, SURFACE_WORKSPACE);
    anchor_preview_at(&user_root).expect("anchor");
    let granted = grant_preview(&binding, Some(&session.workspace_id));
    Fixture {
        root,
        service,
        binding,
        instance_id: session.instance_id,
        granted,
    }
}

impl Fixture {
    fn kv_set(&self) -> Result<(), PluginWorkspaceError> {
        self.service.kv_set(&PluginWorkspaceKvSetRequest {
            instance_id: self.instance_id.clone(),
            key: KV_KEY.to_owned(),
            value_json: KV_VALUE.to_owned(),
        })
    }

    fn kv_get(&self) -> Result<Option<String>, PluginWorkspaceError> {
        self.service.kv_get(&PluginWorkspaceKvRequest {
            instance_id: self.instance_id.clone(),
            key: KV_KEY.to_owned(),
        })
    }

    fn net_fetch(&self) -> Result<PreviewHostCall, crate::commands::error::SerializableError> {
        self.service.authorize_preview_host_service(
            Some(&self.instance_id),
            host_net::SERVICE_ID,
            host_net::METHOD_FETCH,
        )
    }
}

/// 手册主示例的写法：`storage.kv` 声明给 Worker id。正式安装照样写成界面授权，预览也一样。
#[test]
fn kv_declared_for_a_worker_like_the_manual_is_usable_by_the_surface() {
    let fixture = open(vec![request(PERMISSION_STORAGE_KV, WORKER_ID)]);
    assert_eq!(fixture.granted, [PERMISSION_STORAGE_KV, UI_WORKSPACE]);
    fixture.kv_set().expect("kv set");
    assert_eq!(fixture.kv_get().expect("kv get").as_deref(), Some(KV_VALUE));
}

#[test]
fn kv_declared_for_host_is_usable_by_the_surface() {
    let fixture = open(vec![request(PERMISSION_STORAGE_KV, HOST_WORKER_ID)]);
    assert_eq!(fixture.granted, [PERMISSION_STORAGE_KV, UI_WORKSPACE]);
    fixture.kv_set().expect("kv set");
    assert_eq!(fixture.kv_get().expect("kv get").as_deref(), Some(KV_VALUE));
}

#[test]
fn undeclared_capability_is_not_granted() {
    let fixture = open(Vec::new());
    assert_eq!(fixture.granted, [UI_WORKSPACE]);
    assert!(!fixture.binding.allows(PERMISSION_STORAGE_KV));
    assert!(matches!(
        fixture.kv_get(),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
}

/// 声明了、但不在预览支持名单里的权限不授予，调用照现有的权限拒绝返回（不新增错误码）。
#[test]
fn declared_capabilities_outside_the_supported_list_are_not_granted() {
    let mut requested = UNSUPPORTED
        .iter()
        .map(|permission| request(permission, HOST_WORKER_ID))
        .collect::<Vec<_>>();
    requested.push(request(PERMISSION_STORAGE_KV, HOST_WORKER_ID));
    let fixture = open(requested);
    for permission in UNSUPPORTED {
        assert!(!fixture.binding.allows(permission), "{permission}");
        assert!(!fixture.granted.iter().any(|item| item == permission));
    }
    assert!(fixture.binding.allows(PERMISSION_STORAGE_KV));
    for item in &fixture.granted {
        let item = item.as_str();
        assert!(item == UI_WORKSPACE || PREVIEW_SUPPORTED_CAPABILITIES.contains(&item));
    }
    assert!(matches!(
        fixture.service.runtime_plugin_id(&fixture.instance_id),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
}

/// 窗口类权限只记在被 `windows[]` 引用的 workspace 上（`records_on_workspace`）；预览界面开的
/// workspace 没被引用，判定为未声明。它本身也不在名单里，所以登记里同样没有。
#[test]
fn window_permission_is_not_declared_on_a_workspace_no_window_anchors() {
    let fixture = open(vec![request(PERMISSION_UI_WINDOW, HOST_WORKER_ID)]);
    let manifest = fixture.binding.manifest();
    assert!(!surface_declares(
        manifest,
        PERMISSION_UI_WINDOW,
        SURFACE_WORKSPACE
    ));
    assert!(surface_declares(
        manifest,
        PERMISSION_UI_WINDOW,
        WINDOW_WORKSPACE
    ));
    assert!(!fixture.binding.allows(PERMISSION_UI_WINDOW));
    assert_eq!(fixture.granted, [UI_WORKSPACE]);
}

/// 宿主类权限只认 `worker: "host"`：只声明给 Worker 的 `net.fetch` 进了登记（供 Worker 用），
/// 但界面清单里没有，界面调联网被拒。
#[test]
fn net_fetch_declared_only_for_a_worker_stays_closed_to_the_surface() {
    let fixture = open(vec![request(HOST_PERMISSION_NET_FETCH, WORKER_ID)]);
    assert!(fixture.binding.allows(HOST_PERMISSION_NET_FETCH));
    assert_eq!(fixture.granted, [UI_WORKSPACE]);
    let error = fixture.net_fetch().expect_err("surface net.fetch");
    assert_eq!(error.code, PLUGIN_HOST_SERVICE_DENIED);
}

#[test]
fn net_fetch_declared_for_host_is_granted_to_the_surface() {
    let fixture = open(vec![request(HOST_PERMISSION_NET_FETCH, HOST_WORKER_ID)]);
    assert_eq!(fixture.granted, [HOST_PERMISSION_NET_FETCH, UI_WORKSPACE]);
    let call = fixture.net_fetch().expect("surface net.fetch");
    assert!(matches!(call, PreviewHostCall::NetFetch { .. }));
}

/// 本机装着同真实 id 的正式插件、授权表里也给了 `storage.kv`：预览包没声明，预览仍被拒。
#[test]
fn official_grants_of_the_same_id_do_not_open_undeclared_capabilities() {
    let fixture = open(Vec::new());
    let conn = crate::storage::db::open_user_db(fixture.root.path()).expect("db");
    let official = manifest(vec![request(PERMISSION_STORAGE_KV, WORKER_ID)]);
    let manifest_json = serde_json::to_string(&official).expect("manifest json");
    conn.execute(
        "INSERT INTO plugin_registry (
             plugin_id, version, source, status, manifest_json, package_hash,
             signature, permissions_json, installed_at, updated_at
         ) VALUES (?1, '1.0.0', 'test', 'enabled', ?2, '', '', '[]', 1, 1)",
        rusqlite::params![REAL_PLUGIN_ID, manifest_json],
    )
    .expect("official registry row");
    for plugin_id in [REAL_PLUGIN_ID, STUDIO_PREVIEW_PLUGIN_ID] {
        conn.execute(
            "INSERT INTO plugin_permission(plugin_id,permission,scope_id,granted,granted_at) \
             VALUES(?1,?2,?3,1,1)",
            rusqlite::params![plugin_id, PERMISSION_STORAGE_KV, SURFACE_WORKSPACE],
        )
        .expect("official grant row");
    }
    assert!(matches!(
        fixture.kv_get(),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
    assert_eq!(fixture.granted, [UI_WORKSPACE]);
}
