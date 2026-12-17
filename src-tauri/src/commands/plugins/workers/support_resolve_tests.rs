//! Worker 服务解析只覆盖已安装插件：预览锚点行与卸载墓碑都拿不到解析行。

use std::path::Path;

use super::resolve_registered_plugins;
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::registry::{PluginRegistry, STATUS_DISABLED, STATUS_UNINSTALLED};
use crate::plugin::registry_preview_anchor::{anchor_preview_at, preview_anchor_manifest};
use crate::storage::db::user_schema::open_user_db;

const FORMAL_ID: &str = "com.example.resolve-formal";
const TOMBSTONED_ID: &str = "com.example.resolve-tombstoned";

/// 带一个 Worker 和一项必需服务的清单 JSON；只要被解析，就会写出一行 `missing`。
fn with_required_service(plugin_id: &str) -> serde_json::Value {
    let mut value = serde_json::to_value(preview_anchor_manifest()).expect("manifest json");
    value["plugin_id"] = plugin_id.into();
    value["workers"] = serde_json::json!([{
        "id": "main",
        "entrypoint": "payload/worker/main.py",
        "protocol_version": "2.0",
        "isolation": "sandboxed_plugin",
        "activation": "on_demand",
        "resource_limits": {"memory_mb": 512, "cpu_percent": 25, "max_inflight": 8}
    }]);
    value["required_services"] = serde_json::json!([{
        "service_id": "stabledge.document-parser",
        "version": ">=1.2, <2.0",
        "worker": "main"
    }]);
    value
}

fn put_row(registry: &PluginRegistry, plugin_id: &str, status: &str) {
    let manifest = serde_json::from_value(with_required_service(plugin_id)).expect("manifest");
    registry
        .upsert(&manifest, "local", status, "hash", &[])
        .expect("registry row");
}

fn resolution_rows(user_root: &Path, plugin_id: &str) -> i64 {
    let conn = open_user_db(user_root).expect("db");
    conn.query_row(
        "SELECT COUNT(*) FROM plugin_worker_resolution WHERE plugin_id=?1",
        [plugin_id],
        |row| row.get(0),
    )
    .expect("resolution count")
}

#[test]
fn resolution_skips_the_preview_anchor_and_tombstones() {
    let root = tempfile::tempdir().expect("user root");
    let registry = PluginRegistry::new(root.path().to_path_buf());
    put_row(&registry, FORMAL_ID, STATUS_DISABLED);
    put_row(&registry, TOMBSTONED_ID, STATUS_UNINSTALLED);
    // 锚点行本身不含声明；这里故意把它的清单换成带 Worker 依赖的版本，
    // 证明过滤靠的是 `list` 排除保留 id，而不是碰巧没有声明。
    anchor_preview_at(root.path()).expect("anchor");
    let tampered = with_required_service(STUDIO_PREVIEW_PLUGIN_ID).to_string();
    open_user_db(root.path())
        .expect("db")
        .execute(
            "UPDATE plugin_registry SET manifest_json=?1 WHERE plugin_id=?2",
            rusqlite::params![tampered, STUDIO_PREVIEW_PLUGIN_ID],
        )
        .expect("tamper anchor manifest");

    resolve_registered_plugins(&registry, root.path()).expect("resolve");

    assert!(
        resolution_rows(root.path(), FORMAL_ID) > 0,
        "正式插件照常解析"
    );
    assert_eq!(resolution_rows(root.path(), STUDIO_PREVIEW_PLUGIN_ID), 0);
    assert_eq!(resolution_rows(root.path(), TOMBSTONED_ID), 0);
}
