use super::*;

fn record(status: &str) -> PluginRecord {
    let manifest: crate::plugin::manifest::PluginManifest =
        serde_json::from_value(serde_json::json!({
            "schema_version": 3,
            "plugin_id": "com.example.window",
            "name": "Window",
            "version": "1.0.0",
            "minimum_app_version": "0.3.7",
            "platforms": ["windows-x86_64"],
            "files": {},
            "publisher": "Example",
            "publisher_key_id": "test-key",
            "signature": "test-signature"
        }))
        .expect("manifest fixture");
    PluginRecord {
        plugin_id: manifest.plugin_id.clone(),
        version: manifest.version.clone(),
        source: "local".to_owned(),
        status: status.to_owned(),
        manifest,
        permissions: Vec::new(),
        granted_permissions: Vec::new(),
        workspace_permissions: Vec::new(),
        host_permissions: Vec::new(),
        installed_at: 0,
        updated_at: 0,
        trust_level: "local".to_owned(),
        installed_by: None,
    }
}

#[test]
fn bootstrap_record_requires_an_enabled_plugin() {
    assert!(require_enabled(Some(record(STATUS_ENABLED))).is_ok());
    assert!(require_enabled(Some(record("disabled"))).is_err());
    assert!(require_enabled(Some(record(crate::plugin::registry::STATUS_UNINSTALLED))).is_err());
    assert!(require_enabled(None).is_err());
}
