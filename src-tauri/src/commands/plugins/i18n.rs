//! Plugin UI message catalog delivery (plugin-private i18n, never the host's).
//!
//! The host reads `payload/i18n/*.json` out of the signed package and hands it
//! to the iframe over the workspace bridge. It must never be merged into the
//! application i18next instance.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(feature = "gui")]
use tauri::State;

use super::registry_error;
use crate::commands::error::CommandResult;
use crate::plugin::constants::PLUGIN_I18N_CATALOG_MAX_BYTES;
use crate::plugin::i18n_validate::{parse_ui_catalog, UiCatalogFile};
use crate::plugin::layout::STUDIO_PREVIEW_PLUGIN_ID;
use crate::plugin::manifest::PluginI18n;
use crate::plugin::package_read::read_declared_file;
use crate::plugin::workspace::PluginWorkspaceService;
use crate::plugin_studio::PreviewCatalogSource;
use crate::state::AppState;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct PluginI18nBundle {
    /// Locale actually served; empty when the plugin ships no catalog.
    pub locale: String,
    pub messages: BTreeMap<String, String>,
}

/// `locale` must be one of `manifest.i18n.languages[].locale`; the caller
/// resolves it with the shared pick algorithm before asking.
/// Fail-soft: an absent / drifted / malformed catalog yields empty messages.
/// 工作室预览的保留 id 只读当前有效预览的预览包（见 [`preview_catalog`]），不查注册表。
#[cfg(feature = "gui")]
#[tauri::command]
#[specta::specta]
pub async fn plugin_i18n_messages(
    state: State<'_, AppState>,
    plugin_id: String,
    locale: String,
) -> CommandResult<PluginI18nBundle> {
    if plugin_id == STUDIO_PREVIEW_PLUGIN_ID {
        let catalog = preview_catalog(&state.plugin_workspace, &locale);
        return Ok(serve(catalog, &plugin_id, &locale));
    }
    let record = state
        .plugin_manager
        .registry()
        .get(&plugin_id)
        .map_err(registry_error)?;
    let Some(record) = record else {
        return Ok(empty_bundle(&locale));
    };
    let plugin_root = state.plugin_dir();
    let catalog = read_catalog(record.manifest.i18n.as_ref(), &locale, |path| {
        read_declared_file(&record, &plugin_root, path, PLUGIN_I18N_CATALOG_MAX_BYTES)
    });
    Ok(serve(catalog, &plugin_id, &locale))
}

/// 当前有效预览的预览包词表；没有有效预览时按「没声明」处理（空词表、不记日志）。
fn preview_catalog(
    workspace: &PluginWorkspaceService,
    locale: &str,
) -> Result<Option<PluginI18nBundle>, CatalogRejected> {
    let Some(source) = PreviewCatalogSource::current(workspace) else {
        return Ok(None);
    };
    read_catalog(source.i18n(), locale, |path| {
        source.read(path, PLUGIN_I18N_CATALOG_MAX_BYTES)
    })
}

fn empty_bundle(locale: &str) -> PluginI18nBundle {
    PluginI18nBundle {
        locale: locale.to_owned(),
        messages: BTreeMap::new(),
    }
}

/// 读不到就给空词表；声明了却不可用时照旧留痕。
fn serve(
    catalog: Result<Option<PluginI18nBundle>, CatalogRejected>,
    plugin_id: &str,
    locale: &str,
) -> PluginI18nBundle {
    match catalog {
        Ok(Some(bundle)) => bundle,
        Ok(None) => empty_bundle(locale),
        Err(reason) => {
            // 仍然 fail-soft，但必须留痕：插件作者把 `ui_catalog` 写成扁平
            // 键值表时，静默返回空表会让他们以为宿主根本没有注入词表。
            tracing::warn!(
                target: "plugin_i18n",
                plugin_id = %plugin_id,
                locale = %locale,
                reason = %reason,
                "plugin ui_catalog ignored; expected {{ \"locale\": ..., \"messages\": {{...}} }}"
            );
            empty_bundle(locale)
        }
    }
}

/// 词表为何被丢弃；只用于日志，不进 IPC。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CatalogRejected {
    /// 清单声明了 `ui_catalog`，但包内读不到或与签名不符。
    Unreadable,
    /// 不是 `{ "locale": ..., "messages": {...} }` 形状。
    Malformed,
    /// 文件里的 `locale` 与清单声明不一致。
    LocaleMismatch,
}

impl std::fmt::Display for CatalogRejected {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Unreadable => "unreadable",
            Self::Malformed => "malformed",
            Self::LocaleMismatch => "locale_mismatch",
        })
    }
}

/// `Ok(None)` 表示插件没为该 locale 声明词表（合法）；`Err` 表示声明了但不可用。
/// `read_file` 按清单哈希读包内文件（正式包走 `read_declared_file`，预览包走
/// [`PreviewCatalogSource::read`]），读不到返回 `None`。
fn read_catalog(
    i18n: Option<&PluginI18n>,
    locale: &str,
    read_file: impl FnOnce(&str) -> Option<Vec<u8>>,
) -> Result<Option<PluginI18nBundle>, CatalogRejected> {
    let Some(language) =
        i18n.and_then(|i18n| i18n.languages.iter().find(|entry| entry.locale == locale))
    else {
        return Ok(None);
    };
    let Some(catalog_path) = language.ui_catalog.as_ref() else {
        return Ok(None);
    };
    let bytes = read_file(catalog_path).ok_or(CatalogRejected::Unreadable)?;
    let parsed = parse_catalog(&bytes)?;
    if parsed.locale != language.locale {
        return Err(CatalogRejected::LocaleMismatch);
    }
    Ok(Some(PluginI18nBundle {
        locale: parsed.locale,
        messages: parsed.messages,
    }))
}

fn parse_catalog(bytes: &[u8]) -> Result<UiCatalogFile, CatalogRejected> {
    parse_ui_catalog(bytes).ok_or(CatalogRejected::Malformed)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 能力探测插件把词表写成扁平键值表，宿主必须识别为格式错误而非空词表。
    #[test]
    fn flat_key_value_catalog_is_rejected_as_malformed() {
        let flat = br#"{"probe.canary": "hello"}"#;
        assert_eq!(parse_catalog(flat).unwrap_err(), CatalogRejected::Malformed);
        let wrapped = r#"{"locale":"zh-CN","messages":{"probe.canary":"你好"}}"#;
        let parsed = parse_catalog(wrapped.as_bytes()).expect("wrapped catalog parses");
        assert_eq!(parsed.locale, "zh-CN");
        assert_eq!(
            parsed.messages.get("probe.canary").map(String::as_str),
            Some("你好")
        );
    }
}

#[cfg(test)]
#[path = "i18n_preview_tests.rs"]
mod preview_tests;
