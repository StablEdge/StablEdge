//! 导入前检查、导出往返与 Skill 打包。

use super::codes;
use super::constants::MANIFEST_FILE;
use super::export::export_theme;
use super::inspect::inspect_package;
use super::pack::pack_theme;
use super::store;
use super::test_support::*;
use serde_json::json;
use std::collections::BTreeSet;
use std::path::Path;

fn names_in(package: &Path) -> BTreeSet<String> {
    let archive = zip::ZipArchive::new(std::fs::File::open(package).unwrap()).unwrap();
    archive.file_names().map(str::to_string).collect()
}

#[test]
fn inspect_reports_summary_preview_and_update_candidates() {
    let dir = tempfile::tempdir().unwrap();
    let package = write_package(dir.path(), "sea.sdt", &valid_entries());
    let root = dir.path().join("themes");
    let report = inspect_package(&package, &root, APP_VERSION).unwrap();
    assert!(report.ok, "{:?}", report.errors);
    assert_eq!(report.name.get("zh-CN").map(String::as_str), Some("海风"));
    assert_eq!(report.author_theme_id.as_deref(), Some("sea-breeze"));
    assert_eq!(report.min_app_version.as_deref(), Some("0.4.6"));
    assert!(report.has_layout);
    assert!(report
        .preview
        .as_ref()
        .is_some_and(|image| !image.base64.is_empty()));
    assert_eq!(report.report.fonts.len(), 1);
    assert!(report.update_candidates.is_empty());
    assert!(!root.exists(), "inspect must not write the library");

    let theme_id = import(&package, &root, None).unwrap();
    let report = inspect_package(&package, &root, APP_VERSION).unwrap();
    assert_eq!(report.update_candidates.len(), 1);
    assert_eq!(report.update_candidates[0].theme_id, theme_id);
}

#[test]
fn inspect_collects_errors_instead_of_failing() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("themes");
    let bad_svg = with_entry(
        valid_entries(),
        "assets/icons/logo.svg",
        b"<svg><g></svg>".to_vec(),
    );
    let report = inspect_package(
        &write_package(dir.path(), "a.sdt", &bad_svg),
        &root,
        APP_VERSION,
    )
    .unwrap();
    assert!(!report.ok);
    assert_eq!(report.errors[0].code, codes::SVG_INVALID);
    assert_eq!(
        report.name.get("en").map(String::as_str),
        Some("Sea Breeze")
    );

    let mut manifest = manifest();
    manifest["minAppVersion"] = json!("9.0.0");
    manifest["brand"]["logo"] = json!("assets/icons/missing.svg");
    let entries = with_manifest(valid_entries(), &manifest);
    let report = inspect_package(
        &write_package(dir.path(), "b.sdt", &entries),
        &root,
        APP_VERSION,
    )
    .unwrap();
    let found: BTreeSet<&str> = report
        .errors
        .iter()
        .map(|issue| issue.code.as_str())
        .collect();
    assert!(
        found.contains(codes::APP_TOO_OLD) && found.contains(codes::ASSET_MISSING),
        "{found:?}"
    );

    let not_zip = dir.path().join("c.sdt");
    std::fs::write(&not_zip, b"plain").unwrap();
    let report = inspect_package(&not_zip, &root, APP_VERSION).unwrap();
    assert_eq!(report.errors[0].code, codes::PACKAGE_INVALID);

    let missing = dir.path().join("missing.sdt");
    assert_eq!(
        inspect_package(&missing, &root, APP_VERSION)
            .unwrap_err()
            .code,
        codes::PACKAGE_UNREADABLE
    );
}

#[test]
fn export_round_trips_and_keeps_the_author_id() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("themes");
    let package = write_package(dir.path(), "sea.sdt", &valid_entries());
    let theme_id = import(&package, &root, None).unwrap();
    let output = dir.path().join("out.sdt");
    let result = export_theme(&root, &theme_id, &output, None).unwrap();
    assert_eq!(result.bytes, std::fs::metadata(&output).unwrap().len());
    let names = names_in(&output);
    assert!(
        names.contains(MANIFEST_FILE)
            && names.contains("preview.png")
            && names.contains("icon.png")
    );
    assert!(names
        .iter()
        .any(|name| name.starts_with("assets/fonts/") && name.ends_with(".ttf")));
    assert!(!output.with_extension("sdt.tmp").exists());

    let again = import(&output, &root, Some(&theme_id)).unwrap();
    assert_eq!(again, theme_id);
    let summary = store::summary(&root, &theme_id, None).unwrap();
    assert_eq!(summary.author_theme_id.as_deref(), Some("sea-breeze"));
    let copy = import(&output, &root, None).unwrap();
    assert_ne!(copy, theme_id);
}

#[test]
fn export_validates_the_path_and_the_optional_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("themes");
    let theme_id = import(
        &write_package(dir.path(), "sea.sdt", &valid_entries()),
        &root,
        None,
    )
    .unwrap();
    let code = |output: &Path, workspace| {
        export_theme(&root, &theme_id, output, workspace)
            .unwrap_err()
            .code
    };
    assert_eq!(
        code(Path::new("relative.sdt"), None),
        codes::EXPORT_PATH_INVALID
    );
    assert_eq!(
        code(&dir.path().join("out.zip"), None),
        codes::EXPORT_PATH_INVALID
    );
    assert_eq!(
        code(&dir.path().join("nope").join("out.sdt"), None),
        codes::EXPORT_PATH_INVALID
    );
    let plugin_leaf = json!({ "root": { "type": "leaf", "leafId": "plugin:demo" } });
    assert_eq!(
        code(&dir.path().join("out.sdt"), Some(plugin_leaf)),
        codes::LAYOUT_INVALID
    );
    assert!(!dir.path().join("out.sdt").exists());

    let workspace = json!({ "root": { "type": "split", "direction": "column", "ratio": 0.5, "children": [
        { "type": "leaf", "kind": "terminal" }, { "type": "leaf", "kind": "conversation" }
    ] } });
    let output = dir.path().join("with-layout.sdt");
    export_theme(&root, &theme_id, &output, Some(workspace)).unwrap();
    let report = inspect_package(&output, &root, APP_VERSION).unwrap();
    assert!(report.ok && report.has_layout, "{:?}", report.errors);
}

#[test]
fn pack_only_collects_theme_files_and_inspects_the_result() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("src");
    for (name, bytes) in valid_entries() {
        let path = source.join(&name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }
    std::fs::write(source.join("notes.txt"), b"private").unwrap();
    std::fs::write(source.join("assets/images/run.js"), b"alert(1)").unwrap();
    std::fs::create_dir_all(source.join("secrets")).unwrap();
    std::fs::write(source.join("secrets/key.png"), png(4, 4)).unwrap();

    let output = dir.path().join("packed.sdt");
    let root = dir.path().join("themes");
    let result = pack_theme(&source, &output, &root, APP_VERSION).unwrap();
    assert!(result.inspect.ok, "{:?}", result.inspect.errors);
    let names = names_in(&output);
    let expected: BTreeSet<String> = valid_entries().into_iter().map(|(name, _)| name).collect();
    assert_eq!(names, expected);

    std::fs::remove_file(source.join(MANIFEST_FILE)).unwrap();
    assert_eq!(
        pack_theme(&source, &output, &root, APP_VERSION)
            .unwrap_err()
            .code,
        codes::MANIFEST_MISSING
    );
    assert_eq!(
        pack_theme(&dir.path().join("none"), &output, &root, APP_VERSION)
            .unwrap_err()
            .code,
        codes::NOT_FOUND
    );
}
