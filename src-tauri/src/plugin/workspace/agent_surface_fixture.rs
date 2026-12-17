//! Q459 界面拦截与来源校验测试的共用夹具：一个已启用、声明全部 `agent.*` 与 `account.*`
//! 的插件，按 `grants` 授予；界面会话直接写进宿主内存，界面种类由测试指定。

use crate::plugin::host_permissions::HOST_WORKER_ID;
use crate::plugin::manifest::PluginManifest;
use crate::plugin::registry_permissions::{
    PERMISSION_ACCOUNT_BALANCE, PERMISSION_ACCOUNT_USAGE, PERMISSION_ACCOUNT_USAGE_MODELS,
};

use super::{ContextReadRate, PluginWorkspaceService, SessionRecord, SESSION_TTL_SECS};

pub(super) const PLUGIN_ID: &str = "com.example.agent-surface";
pub(super) const PLUGIN_VERSION: &str = "1.0.0";
pub(super) const WORKSPACE_ID: &str = "main";
pub(super) const CAPTURE_PROVIDER_ID: &str = "canvas";
pub(super) const CAPTURE_MAX_LONG_EDGE: u32 = 1024;
pub(super) const AGENT_LITE: &str = "agent.lite";
pub(super) const AGENT_TRIGGER: &str = "agent.trigger";
pub(super) const AGENT_CONTEXT: &str = "agent.context";
pub(super) const AGENT_EVENTS: &str = "agent.events";
pub(super) const AGENT_CAPTURE: &str = "agent.capture";
pub(super) const ACCOUNT_CAPABILITIES: [&str; 3] = [
    PERMISSION_ACCOUNT_BALANCE,
    PERMISSION_ACCOUNT_USAGE_MODELS,
    PERMISSION_ACCOUNT_USAGE,
];
pub(super) const STORAGE_KV: &str = "storage.kv";
const UI_WORKSPACE: &str = "ui.workspace";
/// 夹具插件声明的全部能力。
pub(super) const DECLARED: [&str; 9] = [
    AGENT_LITE,
    AGENT_TRIGGER,
    AGENT_CONTEXT,
    AGENT_EVENTS,
    AGENT_CAPTURE,
    ACCOUNT_CAPABILITIES[0],
    ACCOUNT_CAPABILITIES[1],
    ACCOUNT_CAPABILITIES[2],
    STORAGE_KV,
];

pub(super) struct Fixture {
    pub root: tempfile::TempDir,
    pub service: PluginWorkspaceService,
}

fn manifest() -> PluginManifest {
    let requested = DECLARED
        .iter()
        .map(|permission| serde_json::json!({ "permission": permission, "worker": HOST_WORKER_ID }))
        .collect::<Vec<_>>();
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "name": "Agent Surface Example",
        "version": PLUGIN_VERSION,
        "minimum_app_version": "0.4.0",
        "requested_permissions": requested,
        "contributions": {
            "workspaces": [{
                "id": WORKSPACE_ID,
                "title": "Main",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "1.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor",
                "capture_providers": [{
                    "id": CAPTURE_PROVIDER_ID,
                    "description": "Canvas",
                    "max_long_edge": CAPTURE_MAX_LONG_EDGE
                }]
            }]
        },
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

/// 装好夹具插件并只授予 `grants`（`ui.workspace` 总是授予）。
pub(super) fn fixture(grants: &[&str]) -> Fixture {
    let root = tempfile::tempdir().expect("root");
    let service = PluginWorkspaceService::new(
        root.path().join("plugin"),
        root.path().join("plugindata"),
        root.path().to_path_buf(),
    );
    service
        .registry
        .upsert(&manifest(), "test", "enabled", "", &[])
        .expect("registry");
    let conn = crate::storage::db::open_user_db(root.path()).expect("db");
    let clear = "DELETE FROM plugin_permission WHERE plugin_id=?1";
    conn.execute(clear, [PLUGIN_ID]).expect("clear grants");
    for permission in DECLARED.iter().chain([UI_WORKSPACE].iter()) {
        let granted = *permission == UI_WORKSPACE || grants.contains(permission);
        conn.execute(
            "INSERT INTO plugin_permission(plugin_id,permission,scope_id,granted,granted_at) \
             VALUES(?1,?2,?3,?4,1)",
            rusqlite::params![PLUGIN_ID, permission, WORKSPACE_ID, granted],
        )
        .expect("grant");
    }
    Fixture { root, service }
}

impl Fixture {
    /// 写入一个指定界面种类的会话，返回它的 `instance_id`。
    pub(super) fn open(&self, surface_kind: &str) -> String {
        let now = chrono::Utc::now().timestamp();
        let instance_id = uuid::Uuid::new_v4().to_string();
        let token = uuid::Uuid::new_v4().simple().to_string();
        let record = SessionRecord {
            scope_user_hash: String::new(),
            plugin_id: PLUGIN_ID.to_owned(),
            version: PLUGIN_VERSION.to_owned(),
            workspace_id: WORKSPACE_ID.to_owned(),
            entrypoint: "payload/ui/index.html".to_owned(),
            bridge_version: "1.0".to_owned(),
            default_worker_id: None,
            surface_kind: surface_kind.to_owned(),
            host_theme: false,
            instance_id: instance_id.clone(),
            token: token.clone(),
            nonce: token.clone(),
            expires_at: now + SESSION_TTL_SECS,
            context: None,
            context_rate_window_started_at: now,
            context_rate_count: 0,
            context_read_rate: ContextReadRate::new(now),
            preview_source: None,
        };
        self.service
            .sessions
            .write()
            .expect("sessions")
            .insert(token, record);
        instance_id
    }
}
