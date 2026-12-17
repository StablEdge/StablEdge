use std::path::Path;

use super::host_permissions::{HOST_PERMISSION_NET_FETCH, HOST_WORKER_ID};
use super::layout::STUDIO_PREVIEW_PLUGIN_ID;
use super::manifest::{PluginManifest, PluginRequestedPermission};
use super::registry::{PluginRegistry, STATUS_DISABLED, STATUS_ENABLED, STATUS_UNINSTALLED};
use super::registry_preview_anchor::{
    anchor_preview_at, preview_anchor_manifest, remove_preview_anchor_at, PREVIEW_ANCHOR_SOURCE,
};
use crate::storage::db::user_schema::open_user_db;

const FORMAL_ID: &str = "com.example.anchor-formal";
const DISABLED_ID: &str = "com.example.anchor-disabled";
const TOMBSTONED_ID: &str = "com.example.anchor-tombstoned";

fn manifest(plugin_id: &str) -> PluginManifest {
    serde_json::from_value(serde_json::json!({
        "schema_version": 3,
        "plugin_id": plugin_id,
        "name": "Anchor",
        "version": "1.0.0",
        "minimum_app_version": "0.3.7",
        "contributions": {
            "workspaces": [{
                "id": "main",
                "title": "Main",
                "entrypoint": "payload/ui/index.html",
                "bridge_version": "1.0",
                "allowed_placements": ["replace_editor"],
                "default_placement": "replace_editor"
            }]
        },
        "platforms": ["windows-x86_64"],
        "files": {},
        "publisher": "Test"
    }))
    .expect("manifest")
}

fn anchor(user_root: &Path) {
    anchor_preview_at(user_root).expect("anchor");
}

fn insert_kv(user_root: &Path, plugin_id: &str) -> rusqlite::Result<usize> {
    open_user_db(user_root)?.execute(
        "INSERT INTO plugin_kv(plugin_id,workspace_id,key,value_json,size_bytes,updated_at) \
         VALUES(?1,'main','k','1',1,1)",
        [plugin_id],
    )
}

fn kv_rows(user_root: &Path, plugin_id: &str) -> i64 {
    let conn = open_user_db(user_root).expect("db");
    conn.query_row(
        "SELECT COUNT(*) FROM plugin_kv WHERE plugin_id=?1",
        [plugin_id],
        |row| row.get(0),
    )
    .expect("count")
}

fn grant_rows(user_root: &Path, plugin_id: &str) -> i64 {
    let conn = open_user_db(user_root).expect("db");
    conn.query_row(
        "SELECT COUNT(*) FROM plugin_worker_grant WHERE plugin_id=?1",
        [plugin_id],
        |row| row.get(0),
    )
    .expect("grant count")
}

/// `list` 看不到锚点行；锚点是否存在、长什么样直接按 id 取。
#[test]
fn anchor_is_hidden_from_list_and_removable() {
    let root = tempfile::tempdir().expect("user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    registry.anchor_preview().expect("anchor");

    let listed = registry.list().expect("list with anchor");
    assert!(listed.is_empty(), "list 不能返回锚点行");
    let anchor = registry
        .get(STUDIO_PREVIEW_PLUGIN_ID)
        .expect("get")
        .expect("anchor row");
    assert_eq!(anchor.status, STATUS_UNINSTALLED);
    assert_ne!(anchor.status, STATUS_ENABLED);
    assert_eq!(anchor.source, PREVIEW_ANCHOR_SOURCE);
    assert_eq!(anchor.manifest.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
    assert!(anchor.permissions.is_empty());

    assert!(registry.remove_preview_anchor().expect("remove"));
    let after = registry.get(STUDIO_PREVIEW_PLUGIN_ID).expect("get");
    assert!(after.is_none());
    assert!(!registry.remove_preview_anchor().expect("remove again"));
}

/// 锚点清单只有反序列化必填字段，序列化后能原样读回。
#[test]
fn anchor_manifest_is_minimal_and_round_trips() {
    let anchor = preview_anchor_manifest();
    assert_eq!(anchor.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
    assert!(anchor.requested_permissions.is_empty());
    assert!(anchor.capabilities.is_empty());
    assert!(anchor.workers.is_empty());
    assert!(anchor.workspaces.is_empty());
    assert!(anchor.contributions.is_none());
    assert!(anchor.ai_runtime.is_none());
    let json = serde_json::to_string(&anchor).expect("serialize");
    let back: PluginManifest = serde_json::from_str(&json).expect("deserialize");
    assert_eq!(back.plugin_id, STUDIO_PREVIEW_PLUGIN_ID);
    assert!(back.requested_permissions.is_empty());
}

/// 重复写锚点不能走「先删后插」，否则外键生效时会级联删掉预览已写下的数据。
#[test]
fn re_anchoring_keeps_rows_that_reference_the_anchor() {
    let root = tempfile::tempdir().expect("user root");
    anchor(root.path());
    insert_kv(root.path(), STUDIO_PREVIEW_PLUGIN_ID).expect("preview kv");
    anchor(root.path());
    assert_eq!(kv_rows(root.path(), STUDIO_PREVIEW_PLUGIN_ID), 1);
}

#[test]
fn anchor_never_touches_formal_rows() {
    let root = tempfile::tempdir().expect("user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    let formal = manifest(FORMAL_ID);
    registry
        .upsert(&formal, "local", STATUS_ENABLED, "hash", &[])
        .expect("formal");
    insert_kv(root.path(), FORMAL_ID).expect("formal kv");

    anchor(root.path());
    assert!(remove_preview_anchor_at(root.path()).expect("remove"));

    let formal = registry.get(FORMAL_ID).expect("get").expect("formal row");
    assert_eq!(formal.status, STATUS_ENABLED);
    assert_eq!(formal.source, "local");
    assert_eq!(kv_rows(root.path(), FORMAL_ID), 1);
}

/// 删除只认「保留 id + uninstalled」；即便锚点行被改成别的状态也不误删。
#[test]
fn removal_is_limited_to_the_uninstalled_reserved_row() {
    let root = tempfile::tempdir().expect("user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    anchor(root.path());
    registry
        .set_status(STUDIO_PREVIEW_PLUGIN_ID, STATUS_ENABLED)
        .expect("tamper");
    assert!(!remove_preview_anchor_at(root.path()).expect("remove"));
    let kept = registry.get(STUDIO_PREVIEW_PLUGIN_ID).expect("get");
    assert!(kept.is_some());
}

/// 外键是否生效取决于 SQLite 编译选项与连接 PRAGMA，这里不预设，只按实测取值断言：
/// 无锚点时以保留 id 写 `plugin_kv`，失败当且仅当外键开启；有锚点时必定成功。
#[test]
fn foreign_keys_follow_the_connection_setting_and_anchor_satisfies_them() {
    let root = tempfile::tempdir().expect("user root");
    let enabled: i64 = open_user_db(root.path())
        .expect("db")
        .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
        .expect("pragma");
    eprintln!("PRAGMA foreign_keys = {enabled}");

    let without_anchor = insert_kv(root.path(), STUDIO_PREVIEW_PLUGIN_ID);
    assert_eq!(without_anchor.is_err(), enabled == 1);
    let conn = open_user_db(root.path()).expect("db");
    conn.execute(
        "DELETE FROM plugin_kv WHERE plugin_id=?1",
        [STUDIO_PREVIEW_PLUGIN_ID],
    )
    .expect("reset");

    anchor(root.path());
    insert_kv(root.path(), STUDIO_PREVIEW_PLUGIN_ID).expect("kv with anchor");
}

/// 声明了必选宿主权限的清单：读注册表时一旦给它填充授权，就会懒初始化出授权行。
fn with_host_declaration(plugin_id: &str) -> PluginManifest {
    let mut declared = manifest(plugin_id);
    declared
        .requested_permissions
        .push(PluginRequestedPermission {
            permission: HOST_PERMISSION_NET_FETCH.to_owned(),
            worker: HOST_WORKER_ID.to_owned(),
            optional: false,
            scope: None,
        });
    declared
}

/// 正式的启用 / 停用行照常返回；卸载墓碑与锚点行都不出现。
#[test]
fn list_returns_installed_rows_only() {
    let root = tempfile::tempdir().expect("user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    for (plugin_id, status) in [
        (FORMAL_ID, STATUS_ENABLED),
        (DISABLED_ID, STATUS_DISABLED),
        (TOMBSTONED_ID, STATUS_ENABLED),
    ] {
        registry
            .upsert(&manifest(plugin_id), "local", status, "hash", &[])
            .expect("formal row");
    }
    registry.tombstone(TOMBSTONED_ID).expect("tombstone");
    anchor(root.path());

    let listed: Vec<(String, String)> = registry
        .list()
        .expect("list")
        .into_iter()
        .map(|record| (record.plugin_id, record.status))
        .collect();
    assert_eq!(
        listed,
        vec![
            (DISABLED_ID.to_owned(), STATUS_DISABLED.to_owned()),
            (FORMAL_ID.to_owned(), STATUS_ENABLED.to_owned()),
        ]
    );
    let tombstone = registry
        .get(TOMBSTONED_ID)
        .expect("get")
        .expect("tombstone");
    assert_eq!(tombstone.status, STATUS_UNINSTALLED);
}

/// 即便锚点行（或墓碑）的清单里有宿主权限声明，`list` 也不会替它们写授权行：
/// 排除发生在填充授权之前。
#[test]
fn list_never_seeds_grants_for_excluded_rows() {
    let root = tempfile::tempdir().expect("user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    registry
        .upsert(
            &with_host_declaration(TOMBSTONED_ID),
            "local",
            STATUS_UNINSTALLED,
            "hash",
            &[],
        )
        .expect("tombstone row");
    anchor(root.path());
    let tampered = serde_json::to_string(&with_host_declaration(STUDIO_PREVIEW_PLUGIN_ID))
        .expect("manifest json");
    open_user_db(root.path())
        .expect("db")
        .execute(
            "UPDATE plugin_registry SET manifest_json=?1 WHERE plugin_id=?2",
            rusqlite::params![tampered, STUDIO_PREVIEW_PLUGIN_ID],
        )
        .expect("tamper anchor manifest");

    for plugin_id in [STUDIO_PREVIEW_PLUGIN_ID, TOMBSTONED_ID] {
        assert_eq!(grant_rows(root.path(), plugin_id), 0);
    }
    assert!(registry.list().expect("list").is_empty());
    for plugin_id in [STUDIO_PREVIEW_PLUGIN_ID, TOMBSTONED_ID] {
        assert_eq!(grant_rows(root.path(), plugin_id), 0, "{plugin_id}");
    }
}
