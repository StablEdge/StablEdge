//! 导入链路：正常导入后的落盘形状、取消、替换与残留清理；拒绝样本见 `import_reject_tests.rs`。

use super::asset_refs::collect_refs;
use super::codes;
use super::constants::{STAGING_PREFIX, TRASH_PREFIX};
use super::import::{import_package, sweep_leftovers, ImportRequest};
use super::report::{ThemeImportStage, ThemeSource};
use super::store;
use super::test_support::*;
use serde_json::json;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

const HASH_HEX_LEN: usize = 64;

fn is_hash(text: &str) -> bool {
    text.len() == HASH_HEX_LEN && text.chars().all(|c| c.is_ascii_hexdigit())
}

/// 主题库里没有暂存 / 回收残留，也没有半个主题。
pub(super) fn assert_clean(root: &Path, expected_themes: usize) {
    let Ok(entries) = std::fs::read_dir(root) else {
        assert_eq!(expected_themes, 0);
        return;
    };
    let names: Vec<String> = entries
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    assert!(
        !names
            .iter()
            .any(|name| name.starts_with(STAGING_PREFIX) || name.starts_with(TRASH_PREFIX)),
        "leftovers: {names:?}"
    );
    assert_eq!(
        store::list(root, None).unwrap().len(),
        expected_themes,
        "{names:?}"
    );
}

#[test]
fn valid_package_is_imported_with_hashed_assets() {
    let dir = tempfile::tempdir().unwrap();
    let package = write_package(dir.path(), "sea.sdt", &valid_entries());
    let root = dir.path().join("themes");
    let theme_id = import(&package, &root, None).unwrap();
    assert!(super::ids::validate_theme_id(&theme_id).is_ok());
    assert_clean(&root, 1);

    let summary = &store::list(&root, None).unwrap()[0];
    assert_eq!(summary.theme_id, theme_id);
    assert_eq!(summary.author_theme_id.as_deref(), Some("sea-breeze"));
    assert_eq!(summary.name.get("zh-CN").map(String::as_str), Some("海风"));
    assert!(summary.has_layout);
    assert!(summary.icon_hash.as_deref().is_some_and(is_hash));

    let payload = store::load_payload(&root, &theme_id, 7).unwrap();
    assert_eq!(payload.revision, 7);
    assert_eq!(payload.manifest.id.as_deref(), Some(theme_id.as_str()));
    let refs = collect_refs(&payload.manifest);
    assert!(!refs.is_empty());
    for r in &refs {
        assert!(is_hash(&r.path), "{} -> {}", r.field, r.path);
        assert!(
            payload.assets.iter().any(|asset| asset.hash == r.path),
            "{}",
            r.field
        );
    }

    let meta = store::read_meta(&root.join(&theme_id)).unwrap();
    assert_eq!(meta.source, ThemeSource::Imported);
    assert!(is_hash(&meta.package_sha256));
    assert_eq!(meta.report.fonts.len(), 1);
    assert_eq!(meta.report.fonts[0].family.as_deref(), Some("sea sans"));
    assert!(meta
        .report
        .dropped_tokens
        .iter()
        .any(|token| token.name == "--not-listed"));

    let logo = payload
        .manifest
        .brand
        .as_ref()
        .and_then(|brand| brand.logo.clone())
        .unwrap();
    let svg = store::read_theme_asset(&root, &theme_id, &logo, 0, 1024 * 1024).unwrap();
    let svg = String::from_utf8(svg).unwrap();
    assert!(svg.starts_with("<svg"));
    assert!(!svg.contains("onload"));
    let head = store::read_theme_asset(&root, &theme_id, &logo, 0, 4).unwrap();
    assert_eq!(head, b"<svg");
    let unknown = "0".repeat(HASH_HEX_LEN);
    assert_eq!(
        store::read_theme_asset(&root, &theme_id, &unknown, 0, 1)
            .unwrap_err()
            .code,
        codes::ASSET_NOT_IN_MANIFEST
    );
}

#[test]
fn cancelling_mid_import_leaves_nothing_behind() {
    let dir = tempfile::tempdir().unwrap();
    let package = write_package(dir.path(), "sea.sdt", &valid_entries());
    let root = dir.path().join("themes");
    let cancel = AtomicBool::new(false);
    let mut progress = |stage: ThemeImportStage, _: u64, _: u64, _: Option<&str>| {
        if stage == ThemeImportStage::Verify {
            cancel.store(true, Ordering::SeqCst);
        }
    };
    let error = import_package(ImportRequest {
        package: &package,
        themes_root: &root,
        app_version: APP_VERSION,
        source: ThemeSource::Imported,
        replace_theme_id: None,
        cancel: &cancel,
        progress: &mut progress,
    })
    .unwrap_err();
    assert_eq!(error.code, codes::CANCELLED);
    assert_clean(&root, 0);
}

#[test]
fn replacing_keeps_the_host_id_and_checks_the_author_id() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("themes");
    let first = write_package(dir.path(), "v1.sdt", &valid_entries());
    let theme_id = import(&first, &root, None).unwrap();

    let mut manifest = manifest();
    manifest["version"] = json!("1.1.0");
    let second = write_package(
        dir.path(),
        "v2.sdt",
        &with_manifest(valid_entries(), &manifest),
    );
    assert_eq!(import(&second, &root, Some(&theme_id)).unwrap(), theme_id);
    assert_clean(&root, 1);
    let summary = store::summary(&root, &theme_id, None).unwrap();
    assert_eq!(summary.version.as_deref(), Some("1.1.0"));

    manifest["id"] = json!("another-theme");
    let other = write_package(
        dir.path(),
        "other.sdt",
        &with_manifest(valid_entries(), &manifest),
    );
    assert_eq!(
        import(&other, &root, Some(&theme_id)).unwrap_err().code,
        codes::REPLACE_MISMATCH
    );
    let unknown = "t0000000000000000";
    assert_eq!(
        import(&first, &root, Some(unknown)).unwrap_err().code,
        codes::NOT_FOUND
    );
    assert_eq!(
        import(&first, &root, Some("../x")).unwrap_err().code,
        codes::ID_INVALID
    );
    assert_clean(&root, 1);
}

#[test]
fn sweep_removes_only_leftovers() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for name in [".staging-abc", ".trash-def", "t0123456789abcdef"] {
        std::fs::create_dir_all(root.join(name).join("raw")).unwrap();
    }
    sweep_leftovers(root);
    assert!(!root.join(".staging-abc").exists());
    assert!(!root.join(".trash-def").exists());
    assert!(root.join("t0123456789abcdef").exists());
}
