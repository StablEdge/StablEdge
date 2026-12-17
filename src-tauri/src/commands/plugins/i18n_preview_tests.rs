//! 工作室预览的 UI 词表（8-6）：保留 id 只读当前有效预览的预览包；预览停止后给空表；
//! 包里的词表格式错、locale 不符、与清单哈希不符或没在清单里登记，都给空表（照旧留痕）。

use std::path::Path;

use sha2::{Digest, Sha256};

use super::*;
use crate::plugin::manifest::{PluginI18nLanguage, PluginManifest};
use crate::plugin_worker::broker::tests::{
    open_worker_preview, preview_worker_manifest, test_broker_with_workspace,
};

const PREVIEW_PLUGIN_ID: &str = "com.example.preview-i18n";
const ISOLATION: &str = "sandboxed_plugin";
const LOCALE: &str = "zh-CN";
const OTHER_LOCALE: &str = "en-US";
const CATALOG_PATH: &str = "payload/i18n/zh-CN.json";
const PACKAGE_DIR: &str = "preview-package";
const MESSAGE_KEY: &str = "preview.greeting";
const CATALOG: &str = r#"{"locale":"zh-CN","messages":{"preview.greeting":"你好"}}"#;
const MISLABELLED: &str = r#"{"locale":"en-US","messages":{"preview.greeting":"hi"}}"#;
const FLAT: &str = r#"{"preview.greeting":"你好"}"#;

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// 预览包声明 `zh-CN` 的 `ui_catalog`；`declared_hash` 为 `None` 时清单 `files` 不登记它。
fn manifest(declared_hash: Option<String>) -> PluginManifest {
    let mut manifest = preview_worker_manifest(PREVIEW_PLUGIN_ID, ISOLATION);
    manifest.i18n = Some(PluginI18n {
        default_locale: LOCALE.to_owned(),
        languages: vec![PluginI18nLanguage {
            locale: LOCALE.to_owned(),
            label: LOCALE.to_owned(),
            display_name: PREVIEW_PLUGIN_ID.to_owned(),
            description: None,
            workspaces: BTreeMap::new(),
            ui_catalog: Some(CATALOG_PATH.to_owned()),
            starter_cards: BTreeMap::new(),
            chat_chips: BTreeMap::new(),
        }],
    });
    if let Some(hash) = declared_hash {
        manifest.files.insert(CATALOG_PATH.to_owned(), hash);
    }
    manifest
}

fn write_catalog(root: &Path, contents: &str) {
    let path = root.join(PACKAGE_DIR).join(CATALOG_PATH);
    std::fs::create_dir_all(path.parent().expect("catalog dir")).expect("create catalog dir");
    std::fs::write(&path, contents).expect("write catalog");
}

/// 写入 `contents`，按 `declared` 登记哈希后开预览，返回保留 id 读到的结果。
fn served(
    contents: &str,
    declared: Option<&str>,
) -> Result<Option<PluginI18nBundle>, CatalogRejected> {
    let root = tempfile::tempdir().expect("tempdir");
    let (_broker, workspace) = test_broker_with_workspace(root.path());
    write_catalog(root.path(), contents);
    let declared_hash = declared.map(|declared| sha256(declared.as_bytes()));
    open_worker_preview(&workspace, root.path(), manifest(declared_hash));
    preview_catalog(&workspace, LOCALE)
}

fn assert_served_empty(catalog: Result<Option<PluginI18nBundle>, CatalogRejected>) {
    let bundle = serve(catalog, STUDIO_PREVIEW_PLUGIN_ID, LOCALE);
    assert_eq!(bundle.locale, LOCALE);
    assert!(bundle.messages.is_empty());
}

#[tokio::test]
async fn the_live_preview_serves_its_own_catalog() {
    let bundle = served(CATALOG, Some(CATALOG))
        .expect("catalog usable")
        .expect("catalog declared");
    assert_eq!(bundle.locale, LOCALE);
    assert_eq!(
        bundle.messages.get(MESSAGE_KEY).map(String::as_str),
        Some("你好")
    );
}

#[tokio::test]
async fn a_revoked_preview_serves_an_empty_catalog() {
    let root = tempfile::tempdir().expect("tempdir");
    let (_broker, workspace) = test_broker_with_workspace(root.path());
    write_catalog(root.path(), CATALOG);
    let hash = sha256(CATALOG.as_bytes());
    let (binding, _instance_id) =
        open_worker_preview(&workspace, root.path(), manifest(Some(hash)));
    binding.revoke();
    let catalog = preview_catalog(&workspace, LOCALE);
    assert!(matches!(catalog, Ok(None)));
    assert_served_empty(catalog);
}

#[tokio::test]
async fn no_preview_at_all_serves_an_empty_catalog() {
    let root = tempfile::tempdir().expect("tempdir");
    let (_broker, workspace) = test_broker_with_workspace(root.path());
    write_catalog(root.path(), CATALOG);
    let catalog = preview_catalog(&workspace, LOCALE);
    assert!(matches!(catalog, Ok(None)));
    assert_served_empty(catalog);
}

#[tokio::test]
async fn an_undeclared_locale_is_not_a_catalog() {
    let root = tempfile::tempdir().expect("tempdir");
    let (_broker, workspace) = test_broker_with_workspace(root.path());
    write_catalog(root.path(), CATALOG);
    let hash = sha256(CATALOG.as_bytes());
    open_worker_preview(&workspace, root.path(), manifest(Some(hash)));
    let catalog = preview_catalog(&workspace, OTHER_LOCALE);
    assert!(matches!(catalog, Ok(None)));
}

#[tokio::test]
async fn malformed_or_mislabelled_catalogs_serve_empty() {
    let flat = served(FLAT, Some(FLAT));
    assert_eq!(flat.as_ref().unwrap_err(), &CatalogRejected::Malformed);
    assert_served_empty(flat);
    let mislabelled = served(MISLABELLED, Some(MISLABELLED));
    assert_eq!(
        mislabelled.as_ref().unwrap_err(),
        &CatalogRejected::LocaleMismatch
    );
    assert_served_empty(mislabelled);
}

#[tokio::test]
async fn drifted_or_unlisted_catalogs_are_unreadable() {
    let drifted = served(CATALOG, Some(MISLABELLED));
    assert_eq!(drifted.as_ref().unwrap_err(), &CatalogRejected::Unreadable);
    assert_served_empty(drifted);
    let missing = served(CATALOG, None);
    assert_eq!(missing.as_ref().unwrap_err(), &CatalogRejected::Unreadable);
    assert_served_empty(missing);
}
