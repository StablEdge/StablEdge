//! 展示字段（display_name / description / plugin_type / icon / i18n）的解析与校验，
//! 以及旧版 manifest 在新字段加入后的形状兼容。

use super::tests::v3_manifest;
use super::*;

#[test]
fn v3_accepts_display_metadata_and_independent_i18n() {
    let mut value = v3_manifest();
    value["display_name"] = "Notes".into();
    value["description"] = "Local notes".into();
    value["plugin_type"] = "workspace".into();
    value["icon"] = serde_json::json!({ "resource_id": "icon" });
    value["i18n"] = serde_json::json!({
        "default_locale": "en-US",
        "languages": [
            {
                "locale": "zh-CN",
                "label": "简体中文",
                "display_name": "笔记",
                "description": "本地笔记",
                "workspaces": { "workspace": { "title": "主面板" } },
                "ui_catalog": "payload/i18n/zh-CN.json"
            },
            {
                "locale": "en-US",
                "label": "English",
                "display_name": "Notes",
                "workspaces": { "workspace": { "title": "Main" } }
            }
        ]
    });
    value["files"]["payload/i18n/zh-CN.json"] = serde_json::Value::String("e".repeat(64));
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
}

/// 插件 Skill 问题报告 #11：扁平键值表只在运行时被整份丢弃，打包阶段必须拒绝。
#[test]
fn pack_rejects_flat_or_mismatched_ui_catalog() {
    use crate::plugin::i18n_validate::validate_ui_catalogs;
    let mut value = v3_manifest();
    value["i18n"] = serde_json::json!({
        "default_locale": "zh-CN",
        "languages": [{
            "locale": "zh-CN",
            "label": "简体中文",
            "display_name": "笔记",
            "workspaces": { "workspace": { "title": "主面板" } },
            "ui_catalog": "payload/i18n/zh-CN.json"
        }]
    });
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    let payload = |body: &str| {
        std::collections::BTreeMap::from([(
            "payload/i18n/zh-CN.json".to_owned(),
            body.as_bytes().to_vec(),
        )])
    };
    let wrapped = r#"{"locale":"zh-CN","messages":{"home.title":"首页"}}"#;
    assert!(validate_ui_catalogs(&manifest, &payload(wrapped)).is_ok());
    for invalid in [
        r#"{"home.title":"首页"}"#,
        r#"{"locale":"zh-CN","home.title":"首页"}"#,
        r#"{"locale":"en-US","messages":{}}"#,
        r#"{"locale":"zh-CN","messages":{"count":1}}"#,
        "not json",
    ] {
        assert!(
            matches!(
                validate_ui_catalogs(&manifest, &payload(invalid)),
                Err(ManifestError::I18nInvalid(_))
            ),
            "{invalid}"
        );
    }
    assert!(validate_ui_catalogs(&manifest, &Default::default()).is_err());
}

#[test]
fn v3_rejects_incomplete_i18n_language_entries() {
    let mut value = v3_manifest();
    value["i18n"] = serde_json::json!({
        "default_locale": "en-US",
        "languages": [{
            "locale": "en-US",
            "label": "English",
            "display_name": "Notes"
        }]
    });
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::I18nInvalid(_))
    ));
}

#[test]
fn v3_rejects_invalid_plugin_type() {
    let mut value = v3_manifest();
    value["plugin_type"] = "unknown".into();
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::TypeInvalid)
    ));
}

#[test]
fn v2_rejects_v3_fields_without_changing_legacy_shape() {
    let mut value = serde_json::json!({
        "schema_version": 2,
        "plugin_id": "example.workspace",
        "name": "Workspace",
        "version": "1.0.0",
        "protocol_version": "1.0",
        "minimum_app_version": "0.3.6",
        "capabilities": ["ui.workspace"],
        "workspaces": [{
            "id": "main",
            "title": "Main",
            "entrypoint": "payload/ui/index.html",
            "bridge_version": "1.0",
            "allowed_placements": ["replace_editor"],
            "default_placement": "replace_editor"
        }],
        "platforms": [if cfg!(target_os = "windows") { "windows-x86_64" } else if cfg!(target_arch = "aarch64") { "macos-aarch64" } else if cfg!(target_os = "linux") { "linux-x86_64" } else { "macos-x86_64" }],
        "files": {"payload/ui/index.html": "a".repeat(64)},
        "publisher": "Test",
        "signature": "x".repeat(40)
    });
    value["workers"] = serde_json::json!([]);
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());

    let mut value = serde_json::to_value(manifest).unwrap();
    value["contributions"] = serde_json::json!({});
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(matches!(
        manifest.validate(),
        Err(ManifestError::InvalidField("schema_version"))
    ));
}
