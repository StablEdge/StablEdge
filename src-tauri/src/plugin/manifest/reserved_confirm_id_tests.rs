//! 确认审计专用的保留 id 与预览保留 id 一样，安装（`parse`）与校验（打包共用）都拒绝。

use super::*;

fn with_plugin_id(plugin_id: &str) -> serde_json::Value {
    let mut value = super::tests::v3_manifest();
    value["plugin_id"] = serde_json::Value::String(plugin_id.into());
    value
}

/// 只拦精确相等：相似的正式 id 不误伤。
const SIMILAR_ID: &str = "com.example.studio-preview-confirm";

#[test]
fn both_reserved_ids_are_recognised() {
    for plugin_id in [
        layout::STUDIO_PREVIEW_PLUGIN_ID,
        layout::STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
    ] {
        assert!(layout::is_reserved_plugin_id(plugin_id), "{plugin_id}");
    }
    assert!(!layout::is_reserved_plugin_id(SIMILAR_ID));
    let manifest: PluginManifest = serde_json::from_value(with_plugin_id(SIMILAR_ID)).unwrap();
    assert!(manifest.validate().is_ok());
}

#[test]
fn confirm_id_is_rejected_by_validate() {
    let value = with_plugin_id(layout::STUDIO_PREVIEW_CONFIRM_PLUGIN_ID);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("plugin_id"))
    ));
}

/// 安装链路走 `parse`，同样必须拒绝。
#[test]
fn confirm_id_is_rejected_by_parse() {
    let value = with_plugin_id(layout::STUDIO_PREVIEW_CONFIRM_PLUGIN_ID);
    let bytes = serde_json::to_vec(&value).unwrap();
    assert!(matches!(
        PluginManifest::parse(&bytes),
        Err(ManifestError::InvalidField("plugin_id"))
    ));
}
