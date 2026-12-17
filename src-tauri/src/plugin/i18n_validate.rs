//! Manifest-level plugin i18n / display metadata validation.

use serde::Deserialize;
use std::collections::{BTreeMap, HashSet};

use super::constants::{
    is_valid_locale_tag, is_valid_plugin_type, is_valid_ui_catalog_path,
    PLUGIN_DESCRIPTION_MAX_CHARS, PLUGIN_DISPLAY_NAME_MAX_CHARS, PLUGIN_I18N_CATALOG_MAX_BYTES,
    PLUGIN_I18N_LABEL_MAX_CHARS, PLUGIN_ICON_MEDIA_TYPE,
};
use super::manifest::{ManifestError, PluginManifest};

const UI_CATALOG_KEYS: &[&str] = &["locale", "messages"];

/// `ui_catalog` 文件唯一合法形状；运行时下发与打包校验共用。
#[derive(Debug, Deserialize)]
pub struct UiCatalogFile {
    pub locale: String,
    #[serde(default)]
    pub messages: BTreeMap<String, String>,
}

pub fn parse_ui_catalog(bytes: &[u8]) -> Option<UiCatalogFile> {
    serde_json::from_slice(bytes).ok()
}

/// 打包阶段拒绝运行时会被整份丢弃的词表：第三方作者通常看不到宿主日志。
pub fn validate_ui_catalogs(
    manifest: &PluginManifest,
    payload: &BTreeMap<String, Vec<u8>>,
) -> Result<(), ManifestError> {
    let Some(i18n) = manifest.i18n.as_ref() else {
        return Ok(());
    };
    for entry in &i18n.languages {
        let Some(path) = entry.ui_catalog.as_deref() else {
            continue;
        };
        let path = path.replace('\\', "/");
        let invalid =
            |reason: &str| ManifestError::I18nInvalid(format!("ui_catalog {path}: {reason}"));
        let bytes = payload
            .get(&path)
            .ok_or_else(|| invalid("file is missing"))?;
        if bytes.len() as u64 > PLUGIN_I18N_CATALOG_MAX_BYTES {
            return Err(invalid("exceeds 256 KiB"));
        }
        let only_known_keys = serde_json::from_slice::<serde_json::Value>(bytes)
            .ok()
            .and_then(|value| {
                value.as_object().map(|object| {
                    object
                        .keys()
                        .all(|key| UI_CATALOG_KEYS.contains(&key.as_str()))
                })
            })
            .unwrap_or(false);
        let catalog = parse_ui_catalog(bytes)
            .filter(|_| only_known_keys)
            .ok_or_else(|| {
                invalid("expected { \"locale\": ..., \"messages\": { key: string } }")
            })?;
        if catalog.locale != entry.locale {
            return Err(invalid("locale does not match the i18n.languages entry"));
        }
    }
    Ok(())
}

pub fn validate_display_metadata(manifest: &PluginManifest) -> Result<(), ManifestError> {
    if let Some(name) = manifest.display_name.as_deref() {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.len() > PLUGIN_DISPLAY_NAME_MAX_CHARS {
            return Err(ManifestError::InvalidField("display_name"));
        }
    }
    if let Some(description) = manifest.description.as_deref() {
        let trimmed = description.trim();
        if trimmed.is_empty() || trimmed.len() > PLUGIN_DESCRIPTION_MAX_CHARS {
            return Err(ManifestError::InvalidField("description"));
        }
    }
    if let Some(plugin_type) = manifest.plugin_type.as_deref() {
        if !is_valid_plugin_type(plugin_type) {
            return Err(ManifestError::TypeInvalid);
        }
    }
    if let Some(icon) = manifest.icon.as_ref() {
        let contributions = manifest
            .contributions
            .as_ref()
            .ok_or(ManifestError::InvalidField("icon"))?;
        let resource = contributions
            .resources
            .iter()
            .find(|item| item.id == icon.resource_id)
            .ok_or(ManifestError::InvalidField("icon"))?;
        if resource.media_type != PLUGIN_ICON_MEDIA_TYPE {
            return Err(ManifestError::InvalidField("icon"));
        }
        if !manifest
            .files
            .contains_key(&resource.path.replace('\\', "/"))
        {
            return Err(ManifestError::InvalidField("icon"));
        }
    }
    if let Some(i18n) = manifest.i18n.as_ref() {
        validate_i18n(manifest, i18n)?;
    }
    Ok(())
}

fn validate_i18n(
    manifest: &PluginManifest,
    i18n: &super::manifest::PluginI18n,
) -> Result<(), ManifestError> {
    if !is_valid_locale_tag(&i18n.default_locale) {
        return Err(ManifestError::I18nInvalid("default_locale".into()));
    }
    if i18n.languages.is_empty() {
        return Err(ManifestError::I18nInvalid("languages empty".into()));
    }
    let workspace_ids: Vec<&str> = manifest
        .contributions
        .as_ref()
        .map(|value| {
            value
                .workspaces
                .iter()
                .map(|workspace| workspace.id.as_str())
                .collect()
        })
        .unwrap_or_default();
    let mut seen_locales = HashSet::new();
    let mut default_hit = false;
    for entry in &i18n.languages {
        if !is_valid_locale_tag(&entry.locale) {
            return Err(ManifestError::I18nInvalid("locale".into()));
        }
        if !seen_locales.insert(entry.locale.as_str()) {
            return Err(ManifestError::I18nInvalid("duplicate locale".into()));
        }
        if entry.locale == i18n.default_locale {
            default_hit = true;
        }
        let label = entry.label.trim();
        if label.is_empty() || label.len() > PLUGIN_I18N_LABEL_MAX_CHARS {
            return Err(ManifestError::I18nInvalid("label".into()));
        }
        let display_name = entry.display_name.trim();
        if display_name.is_empty() || display_name.len() > PLUGIN_DISPLAY_NAME_MAX_CHARS {
            return Err(ManifestError::I18nInvalid("display_name".into()));
        }
        if let Some(description) = entry.description.as_deref() {
            let trimmed = description.trim();
            if trimmed.is_empty() || trimmed.len() > PLUGIN_DESCRIPTION_MAX_CHARS {
                return Err(ManifestError::I18nInvalid("description".into()));
            }
        }
        for workspace_id in &workspace_ids {
            let title = entry
                .workspaces
                .get(*workspace_id)
                .map(|item| item.title.trim())
                .filter(|value| !value.is_empty());
            match title {
                Some(value) if value.len() <= PLUGIN_DISPLAY_NAME_MAX_CHARS => {}
                _ => {
                    return Err(ManifestError::I18nInvalid(format!(
                        "workspace title missing for {workspace_id}"
                    )));
                }
            }
        }
        if let Some(catalog) = entry.ui_catalog.as_deref() {
            let normalized = catalog.replace('\\', "/");
            if !is_valid_ui_catalog_path(&normalized) || !manifest.files.contains_key(&normalized) {
                return Err(ManifestError::I18nInvalid("ui_catalog".into()));
            }
        }
    }
    if !default_hit {
        return Err(ManifestError::I18nInvalid(
            "default_locale not in languages".into(),
        ));
    }
    Ok(())
}
