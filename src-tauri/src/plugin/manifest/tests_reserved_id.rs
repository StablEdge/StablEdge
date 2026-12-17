use super::*;

fn with_plugin_id(plugin_id: &str) -> serde_json::Value {
    let mut value = super::tests::v3_manifest();
    value["plugin_id"] = serde_json::Value::String(plugin_id.into());
    value
}

#[test]
fn studio_preview_id_is_rejected_by_validate() {
    let manifest: PluginManifest =
        serde_json::from_value(with_plugin_id(layout::STUDIO_PREVIEW_PLUGIN_ID)).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("plugin_id"))
    ));
}

/// 安装链路走 `parse`，同样必须拒绝。
#[test]
fn studio_preview_id_is_rejected_by_parse() {
    let bytes = serde_json::to_vec(&with_plugin_id(layout::STUDIO_PREVIEW_PLUGIN_ID)).unwrap();
    assert!(matches!(
        PluginManifest::parse(&bytes),
        Err(ManifestError::InvalidField("plugin_id"))
    ));
}

/// 只拦精确相等；相似但不同的 id 照常通过，不误伤正式插件。
#[test]
fn ids_resembling_the_reserved_one_still_validate() {
    for plugin_id in [
        "studio-preview",
        "__studio-preview2",
        "com.example.studio-preview",
    ] {
        let manifest: PluginManifest = serde_json::from_value(with_plugin_id(plugin_id)).unwrap();
        assert!(manifest.validate().is_ok(), "{plugin_id} 不应被拒绝");
    }
}
