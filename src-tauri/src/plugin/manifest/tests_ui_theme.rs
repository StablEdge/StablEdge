use super::*;

fn v3_with_ui(ui: Option<serde_json::Value>) -> serde_json::Value {
    let mut value = super::tests::v3_manifest();
    if let Some(ui) = ui {
        value["ui"] = ui;
    }
    value
}

#[test]
fn ui_theme_defaults_to_host_when_absent() {
    let manifest: PluginManifest = serde_json::from_value(v3_with_ui(None)).unwrap();
    assert!(manifest.validate().is_ok());
    assert!(manifest.ui.is_none());
    assert!(manifest.uses_host_theme());
    let serialized = serde_json::to_value(&manifest).unwrap();
    assert!(
        serialized.get("ui").is_none(),
        "缺省时不序列化，签名字节不变"
    );
}

#[test]
fn ui_theme_host_and_none_parse_and_round_trip() {
    let host: PluginManifest =
        serde_json::from_value(v3_with_ui(Some(serde_json::json!({"theme": "host"})))).unwrap();
    assert!(host.validate().is_ok());
    assert!(host.uses_host_theme());

    let none: PluginManifest =
        serde_json::from_value(v3_with_ui(Some(serde_json::json!({"theme": "none"})))).unwrap();
    assert!(none.validate().is_ok());
    assert!(!none.uses_host_theme());
    assert_eq!(
        none.ui.as_ref().unwrap().theme,
        Some(PluginUiTheme::Disabled)
    );
    assert_eq!(serde_json::to_value(&none).unwrap()["ui"]["theme"], "none");
}

#[test]
fn ui_without_theme_still_uses_host() {
    let manifest: PluginManifest =
        serde_json::from_value(v3_with_ui(Some(serde_json::json!({})))).unwrap();
    assert!(manifest.validate().is_ok());
    assert!(manifest.uses_host_theme());
}

#[test]
fn ui_theme_rejects_unknown_values_and_fields() {
    for ui in [
        serde_json::json!({"theme": "dark"}),
        serde_json::json!({"theme": true}),
        serde_json::json!({"theme": "host", "font_scale": 1}),
    ] {
        assert!(
            serde_json::from_value::<PluginManifest>(v3_with_ui(Some(ui.clone()))).is_err(),
            "{ui} 应被拒绝"
        );
    }
}

#[test]
fn ui_is_rejected_on_v1_knowledge_manifest() {
    let manifest: PluginManifest = serde_json::from_value(serde_json::json!({
        "schema_version": 1,
        "plugin_id": "example.knowledge",
        "name": "Knowledge Provider",
        "version": "1.0.0",
        "entrypoint": "payload/provider.py",
        "protocol_version": "1.0",
        "minimum_app_version": "0.3.6",
        "capabilities": ["knowledge_provider"],
        "resource_limits": {"memory_mb": 256, "cpu_percent": 25},
        "ui": {"theme": "none"},
        "platforms": [if cfg!(target_os = "windows") { "windows-x86_64" } else if cfg!(target_arch = "aarch64") { "macos-aarch64" } else if cfg!(target_os = "linux") { "linux-x86_64" } else { "macos-x86_64" }],
        "files": {"payload/provider.py": "a".repeat(64)},
        "publisher": "Test",
        "signature": "x".repeat(40)
    }))
    .unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("ui"))
    ));
}

#[test]
fn ui_theme_changes_v3_signing_payload() {
    let plain: PluginManifest = serde_json::from_value(v3_with_ui(None)).unwrap();
    let opted_out: PluginManifest =
        serde_json::from_value(v3_with_ui(Some(serde_json::json!({"theme": "none"})))).unwrap();
    assert_ne!(
        plain.signing_payload().unwrap(),
        opted_out.signing_payload().unwrap(),
        "ui.theme 必须进签名字节，防止被改清单关掉或打开宿主样式"
    );
}
