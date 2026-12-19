//! 预览会话的存储授权只认宿主内存登记：未授予即拒、授予后以保留 id 落库、
//! 未声明的能力授予不进、登记作废立即失效。这里也放两个文件共用的夹具；
//! 与同真实 id 正式插件隔离的用例在子模块 `preview_isolation_tests.rs`。

use std::sync::Arc;

use super::*;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::registry_preview_anchor::anchor_preview_at;

#[path = "preview_isolation_tests.rs"]
mod isolation;
#[path = "preview_lookup_tests.rs"]
mod lookup;

const REAL_PLUGIN_ID: &str = "com.example.preview-storage";
const WORKSPACE_ID: &str = "main";
const KV_KEY: &str = "draft";
const PREVIEW_VALUE: &str = r#"{"from":"preview"}"#;
const PLUGIN_UI_PORT: u16 = 43_210;

struct Fixture {
    root: tempfile::TempDir,
    service: PluginWorkspaceService,
    binding: Arc<PreviewBinding>,
    instance_id: String,
}

fn manifest() -> PluginManifest {
    let platform = if cfg!(target_os = "windows") {
        "windows-x86_64"
    } else if cfg!(target_arch = "aarch64") {
        "macos-aarch64"
    } else if cfg!(target_os = "linux") {
        "linux-x86_64"
    } else {
        "macos-x86_64"
    };
    serde_json::from_value(serde_json::json!({
        "schema_version": 2,
        "plugin_id": REAL_PLUGIN_ID,
        "name": "Preview Storage",
        "version": "1.0.0",
        "protocol_version": "1.0",
        "minimum_app_version": "0.3.6",
        "capabilities": ["ui.workspace", "storage.kv", "storage.blob"],
        "workspaces": [{
            "id": WORKSPACE_ID,
            "title": "Preview Storage",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor"
        }],
        "platforms": [platform],
        "files": {},
        "publisher": "Test",
        "signature": "x".repeat(40)
    }))
    .expect("manifest")
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let user_root = root.path().to_path_buf();
    let service = PluginWorkspaceService::new(
        user_root.join("plugin"),
        user_root.join("plugindata"),
        user_root.clone(),
    );
    let binding = Arc::new(PreviewBinding::new(
        manifest(),
        user_root.join("preview-package"),
        user_root.clone(),
        service.preview_data_root(),
    ));
    let session = service
        .open_preview(
            &manifest(),
            user_root.join("preview-package"),
            binding.clone(),
            PLUGIN_UI_PORT,
        )
        .expect("preview session");
    assert_eq!(session.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
    anchor_preview_at(&user_root).expect("anchor");
    Fixture {
        instance_id: session.instance_id,
        root,
        service,
        binding,
    }
}

impl Fixture {
    fn kv_get(&self) -> Result<Option<String>, PluginWorkspaceError> {
        self.service.kv_get(&PluginWorkspaceKvRequest {
            instance_id: self.instance_id.clone(),
            key: KV_KEY.to_owned(),
        })
    }

    fn kv_set(&self, value_json: &str) -> Result<(), PluginWorkspaceError> {
        self.service.kv_set(&PluginWorkspaceKvSetRequest {
            instance_id: self.instance_id.clone(),
            key: KV_KEY.to_owned(),
            value_json: value_json.to_owned(),
        })
    }

    fn db(&self) -> rusqlite::Connection {
        crate::storage::db::open_user_db(self.root.path()).expect("db")
    }

    fn kv_owners(&self) -> Vec<String> {
        let conn = self.db();
        let mut stmt = conn
            .prepare("SELECT plugin_id FROM plugin_kv WHERE key=?1 ORDER BY plugin_id")
            .expect("prepare");
        let rows = stmt
            .query_map([KV_KEY], |row| row.get::<_, String>(0))
            .expect("query");
        let mut owners = Vec::new();
        for row in rows {
            owners.push(row.expect("row"));
        }
        owners
    }
}

#[test]
fn storage_is_denied_until_granted() {
    let fixture = fixture();
    assert!(matches!(
        fixture.kv_get(),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
    assert!(matches!(
        fixture.kv_set(PREVIEW_VALUE),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
    let usage = fixture.service.storage_usage(&fixture.instance_id);
    assert!(usage.is_ok());
    assert!(fixture.kv_owners().is_empty());
}

#[test]
fn granted_kv_round_trips_under_the_reserved_id() {
    let fixture = fixture();
    fixture.binding.grant(&["storage.kv"]);
    fixture.kv_set(PREVIEW_VALUE).expect("kv set");
    assert_eq!(
        fixture.kv_get().expect("kv get").as_deref(),
        Some(PREVIEW_VALUE)
    );
    assert_eq!(fixture.kv_owners(), [STUDIO_PREVIEW_PLUGIN_ID]);
}

#[test]
fn undeclared_capability_stays_denied_even_if_granted() {
    let fixture = fixture();
    let effective = fixture.binding.grant(&["runtime.ai", "storage.kv"]);
    assert!(!effective.contains("runtime.ai"));
    assert!(matches!(
        fixture.service.runtime_plugin_id(&fixture.instance_id),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
}

#[test]
fn revoke_expires_the_session_immediately() {
    let fixture = fixture();
    fixture.binding.grant(&["storage.kv"]);
    fixture.kv_set(PREVIEW_VALUE).expect("kv set");
    fixture.binding.revoke();
    assert!(matches!(
        fixture.kv_get(),
        Err(PluginWorkspaceError::SessionExpired)
    ));
    assert!(matches!(
        fixture.service.storage_usage(&fixture.instance_id),
        Err(PluginWorkspaceError::SessionExpired)
    ));
}

#[test]
fn preview_session_under_a_real_id_is_denied() {
    let fixture = fixture();
    fixture.binding.grant(&["storage.kv"]);
    {
        let mut sessions = fixture.service.sessions.write().expect("sessions");
        for record in sessions.values_mut() {
            record.plugin_id = REAL_PLUGIN_ID.to_owned();
        }
    }
    assert!(matches!(
        fixture.kv_get(),
        Err(PluginWorkspaceError::PermissionDenied)
    ));
}
