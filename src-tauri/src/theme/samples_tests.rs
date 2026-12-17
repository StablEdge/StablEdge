//! 内置示例主题：内嵌体积、manifest 自洽、种入的幂等与不覆盖、临时包清理。

use super::manifest_check::parse_manifest;
use super::report::ThemeSource;
use super::samples::{seed_missing, Sample, SeedRecord, TempPackage, SAMPLES, SAMPLES_FILE};
use super::store;
use super::test_support::{import, APP_VERSION};
use super::validate::validate_manifest;
use std::collections::BTreeSet;
use std::path::Path;

/// 方案约定的内嵌上限；素材由 `scripts/theme-samples.py check` 同口径自检。
const MAX_EMBEDDED_BYTES: usize = 400 * 1024;

fn manifest_bytes(sample: &Sample) -> &'static [u8] {
    sample
        .entries
        .iter()
        .find(|entry| entry.name == "manifest.json")
        .expect("manifest.json")
        .bytes
}

fn seeded(root: &Path) -> Vec<String> {
    store::read_json::<SeedRecord>(&root.join(SAMPLES_FILE))
        .unwrap()
        .unwrap()
        .seeded
}

#[test]
fn embedded_samples_stay_under_budget() {
    let total: usize = SAMPLES
        .iter()
        .flat_map(|sample| sample.entries.iter())
        .map(|entry| entry.bytes.len())
        .sum();
    assert!(total <= MAX_EMBEDDED_BYTES, "embedded {total} bytes");
}

#[test]
fn sample_manifests_validate_cleanly_and_pass_contrast() {
    for sample in SAMPLES {
        let manifest = parse_manifest(manifest_bytes(sample)).unwrap();
        assert_eq!(manifest.id.as_deref(), Some(sample.author_id));
        let names: BTreeSet<String> = sample
            .entries
            .iter()
            .map(|entry| entry.name.to_string())
            .collect();
        let validated = validate_manifest(manifest, &names, APP_VERSION);
        assert!(validated.errors.is_empty(), "{:?}", validated.errors);
        assert!(
            validated.report.dropped_tokens.is_empty(),
            "{:?}",
            validated.report.dropped_tokens
        );
        assert!(
            validated.report.dropped_files.is_empty(),
            "{:?}",
            validated.report.dropped_files
        );
        assert_eq!(validated.report.contrast.len(), 6);
        assert!(validated.report.contrast.iter().all(|result| result.passed));
    }
}

#[test]
fn seeding_imports_each_sample_once() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("themes");
    assert_eq!(seed_missing(&root, APP_VERSION).unwrap(), SAMPLES.len());
    let library = store::list(&root, None).unwrap();
    assert_eq!(library.len(), SAMPLES.len());
    assert!(library
        .iter()
        .all(|theme| theme.source == ThemeSource::Sample));
    assert!(library.iter().all(|theme| theme.preview_hash.is_some()));
    assert_eq!(seeded(&root).len(), SAMPLES.len());

    assert_eq!(seed_missing(&root, APP_VERSION).unwrap(), 0);
    assert_eq!(store::list(&root, None).unwrap().len(), SAMPLES.len());

    // 记录过的不再补：删掉一套后重跑，库里仍然少这一套。
    store::delete(&root, &library[0].theme_id).unwrap();
    assert_eq!(seed_missing(&root, APP_VERSION).unwrap(), 0);
    assert_eq!(store::list(&root, None).unwrap().len(), SAMPLES.len() - 1);
}

#[test]
fn existing_theme_with_same_author_id_is_not_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("themes");
    let package = TempPackage::write(&SAMPLES[0]).unwrap();
    let existing = import(&package.0, &root, None).unwrap();
    drop(package);

    assert_eq!(seed_missing(&root, APP_VERSION).unwrap(), SAMPLES.len() - 1);
    let library = store::list(&root, None).unwrap();
    assert_eq!(library.len(), SAMPLES.len());
    let kept = library
        .iter()
        .find(|theme| theme.theme_id == existing)
        .unwrap();
    assert_eq!(kept.source, ThemeSource::Imported);
    assert!(seeded(&root).iter().any(|id| id == SAMPLES[0].author_id));
}

#[test]
fn corrupt_record_is_rebuilt_without_duplicates() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("themes");
    seed_missing(&root, APP_VERSION).unwrap();
    std::fs::write(root.join(SAMPLES_FILE), b"{not json").unwrap();
    assert_eq!(seed_missing(&root, APP_VERSION).unwrap(), 0);
    assert_eq!(store::list(&root, None).unwrap().len(), SAMPLES.len());
    assert_eq!(seeded(&root).len(), SAMPLES.len());
}

#[test]
fn temp_package_is_removed_on_drop() {
    let package = TempPackage::write(&SAMPLES[1]).unwrap();
    let path = package.0.clone();
    assert!(path.is_file());
    assert!(path.starts_with(std::env::temp_dir()));
    drop(package);
    assert!(!path.exists());
}
