//! 宿主授权的懒初始化只对可运行的插件写行：保留 id 与卸载墓碑经 `get` /
//! `list_host_permissions` / `host_permission_granted` 读取后，`plugin_worker_grant` 不多出行；
//! 墓碑卸载前已有的授权行只读不改；重新装回后照常初始化。

use super::*;
use crate::plugin::registry::STATUS_ENABLED;
use crate::plugin::registry_preview_anchor::anchor_preview_at;

const PLUGIN_ID: &str = "example.lazy-host-grants";
const REQUIRED_PERMISSION: &str = HOST_PERMISSION_SYSTEM_METRICS_READ;
const OPTIONAL_PERMISSION: &str = HOST_PERMISSION_NET_FETCH;

/// 声明一条必选、一条可选宿主权限的清单。
fn manifest(plugin_id: &str) -> PluginManifest {
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": plugin_id,
        "name": "Lazy Host Grants",
        "version": "1.0.0",
        "minimum_app_version": "0.3.8",
        "contributions": {
            "topbar_items": [{
                "id": "metrics",
                "side": "right",
                "label": "Metrics"
            }]
        },
        "requested_permissions": [{
            "permission": REQUIRED_PERMISSION,
            "worker": HOST_WORKER_ID,
            "optional": false
        }, {
            "permission": OPTIONAL_PERMISSION,
            "worker": HOST_WORKER_ID,
            "optional": true,
            "scope": {
                "domains": ["https://example.com"],
                "methods": ["GET"]
            }
        }],
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

fn registry_with(status: &str) -> (tempfile::TempDir, PluginRegistry) {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let manifest = manifest(PLUGIN_ID);
    registry
        .upsert(
            &manifest,
            "developer",
            status,
            "hash",
            &manifest.effective_permissions(),
        )
        .expect("upsert");
    (root, registry)
}

fn set_status(registry: &PluginRegistry, status: &str) {
    open_user_db(&registry.user_root())
        .expect("db")
        .execute(
            "UPDATE plugin_registry SET status=?1 WHERE plugin_id=?2",
            params![status, PLUGIN_ID],
        )
        .expect("status");
}

fn grant_rows(registry: &PluginRegistry, plugin_id: &str) -> i64 {
    open_user_db(&registry.user_root())
        .expect("db")
        .query_row(
            "SELECT COUNT(*) FROM plugin_worker_grant WHERE plugin_id=?1",
            params![plugin_id],
            |row| row.get(0),
        )
        .expect("count")
}

/// 三个读取入口各走一遍。
fn read_all_ways(registry: &PluginRegistry, plugin_id: &str) {
    registry.get(plugin_id).expect("get");
    registry.list_host_permissions(plugin_id).expect("list");
    registry
        .host_permission_granted(plugin_id, REQUIRED_PERMISSION)
        .expect("granted");
}

#[test]
fn uninstalled_row_is_never_lazily_granted() {
    let (_root, registry) = registry_with(STATUS_UNINSTALLED);
    read_all_ways(&registry, PLUGIN_ID);
    assert_eq!(grant_rows(&registry, PLUGIN_ID), 0);
    assert!(!registry
        .host_permission_granted(PLUGIN_ID, REQUIRED_PERMISSION)
        .expect("granted"));
}

#[test]
fn polluted_preview_anchor_is_never_lazily_granted() {
    let root = tempfile::tempdir().expect("temp user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    anchor_preview_at(root.path()).expect("anchor");
    let polluted = manifest(STUDIO_PREVIEW_PLUGIN_ID);
    let polluted = serde_json::to_string(&polluted).expect("json");
    open_user_db(root.path())
        .expect("db")
        .execute(
            "UPDATE plugin_registry SET manifest_json=?1 WHERE plugin_id=?2",
            params![polluted, STUDIO_PREVIEW_PLUGIN_ID],
        )
        .expect("pollute anchor");
    read_all_ways(&registry, STUDIO_PREVIEW_PLUGIN_ID);
    assert_eq!(grant_rows(&registry, STUDIO_PREVIEW_PLUGIN_ID), 0);
}

#[test]
fn enabled_row_is_lazily_granted_on_first_get() {
    let (_root, registry) = registry_with(STATUS_ENABLED);
    assert_eq!(grant_rows(&registry, PLUGIN_ID), 0);
    let record = registry.get(PLUGIN_ID).expect("get").expect("record");
    assert!(record
        .host_permissions
        .iter()
        .any(|grant| grant.permission == REQUIRED_PERMISSION && grant.granted));
    assert_eq!(grant_rows(&registry, PLUGIN_ID), 2);
    assert!(registry
        .host_permission_granted(PLUGIN_ID, REQUIRED_PERMISSION)
        .expect("granted"));
}

#[test]
fn grants_made_before_uninstall_stay_readable_and_unchanged() {
    let (_root, registry) = registry_with(STATUS_ENABLED);
    let before = registry.list_host_permissions(PLUGIN_ID).expect("list");
    assert_eq!(before.len(), 2);
    set_status(&registry, STATUS_UNINSTALLED);

    read_all_ways(&registry, PLUGIN_ID);
    assert_eq!(
        registry.list_host_permissions(PLUGIN_ID).expect("list"),
        before
    );
    assert!(registry
        .host_permission_granted(PLUGIN_ID, REQUIRED_PERMISSION)
        .expect("granted"));
    assert_eq!(grant_rows(&registry, PLUGIN_ID), 2);
}

#[test]
fn reinstalled_tombstone_is_lazily_granted_again() {
    let (_root, registry) = registry_with(STATUS_UNINSTALLED);
    read_all_ways(&registry, PLUGIN_ID);
    assert_eq!(grant_rows(&registry, PLUGIN_ID), 0);

    set_status(&registry, STATUS_ENABLED);
    registry.get(PLUGIN_ID).expect("get");
    assert_eq!(grant_rows(&registry, PLUGIN_ID), 2);
    assert!(registry
        .host_permission_granted(PLUGIN_ID, REQUIRED_PERMISSION)
        .expect("granted"));
}
