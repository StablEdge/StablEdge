use super::*;

#[test]
fn v3_unsigned_manifest_is_valid() {
    let mut value = super::tests::v3_manifest();
    value.as_object_mut().unwrap().remove("publisher_key_id");
    value.as_object_mut().unwrap().remove("signature");
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
    assert!(manifest.signature.is_none());
}

/// 插件 Skill 问题报告 #10：可绑定 Workspace 的 Agent 权限可以归属 `host`，
/// 不需要只为权限归属保留一个 `methods: []` 的占位 Worker。
#[test]
fn v3_bindable_workspace_needs_no_worker() {
    let mut value = super::tests::v3_manifest();
    let contributions = value["contributions"].as_object_mut().unwrap();
    contributions.remove("knowledge_providers");
    contributions["workspaces"][0]
        .as_object_mut()
        .unwrap()
        .remove("worker");
    value["workers"] = serde_json::json!([]);
    value["required_services"] = serde_json::json!([]);
    value["requested_permissions"] = serde_json::json!([
        {"permission": "agent.context", "worker": "host", "optional": false},
        {"permission": "agent.events", "worker": "host", "optional": false},
        {"permission": "storage.kv", "worker": "host", "optional": true}
    ]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
    assert!(manifest
        .effective_permissions()
        .contains(&"agent.context".to_owned()));
}

#[test]
fn v3_surface_connect_accepts_declared_loopback_port_only() {
    let mut value = super::tests::v3_manifest();
    value["requested_permissions"] = serde_json::json!([
        {
            "permission": "net.fetch",
            "worker": "host",
            "scope": {"domains": ["127.0.0.1:17641"], "methods": ["GET"]}
        },
        {"permission": "agent.context", "worker": "main", "optional": false}
    ]);
    value["required_services"] = serde_json::json!([]);
    value["contributions"]["workspaces"][0]["connect"] =
        serde_json::json!(["http://127.0.0.1:17641"]);
    let manifest: PluginManifest = serde_json::from_value(value.clone()).unwrap();
    assert!(manifest.validate().is_ok());
    value["contributions"]["workspaces"][0]["connect"] =
        serde_json::json!(["http://127.0.0.1:9999"]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
}

#[test]
fn v3_wildcard_network_scope_accepts_any_surface_origin() {
    let mut value = super::tests::v3_manifest();
    value["requested_permissions"] = serde_json::json!([
        {
            "permission": "net.fetch",
            "worker": "host",
            "scope": {"domains": ["*"], "methods": ["GET", "POST"]}
        },
        {"permission": "agent.context", "worker": "main", "optional": false}
    ]);
    value["required_services"] = serde_json::json!([]);
    value["contributions"]["workspaces"][0]["connect"] =
        serde_json::json!(["https://api.example.com"]);

    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
}
