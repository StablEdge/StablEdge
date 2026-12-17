//! 主题库读写与激活状态（历史与布局备份）；设备级登录页副本见 `login_copy_tests.rs`。

use super::active::{self, ApplyLayout};
use super::codes;
use super::constants::{MAX_ASSET_READ_BYTES, MAX_HISTORY};
use super::store;
use super::test_support::*;
use serde_json::json;
use std::path::PathBuf;

pub(super) struct Library {
    _dir: tempfile::TempDir,
    pub(super) root: PathBuf,
    package: PathBuf,
    config: PathBuf,
}

pub(super) fn library() -> Library {
    let dir = tempfile::tempdir().unwrap();
    let package = write_package(dir.path(), "sea.sdt", &valid_entries());
    let root = dir.path().join("themes");
    let config = dir.path().join("config");
    Library {
        root,
        package,
        config,
        _dir: dir,
    }
}

impl Library {
    pub(super) fn add(&self) -> String {
        import(&self.package, &self.root, None).unwrap()
    }

    pub(super) fn login_root(&self) -> PathBuf {
        super::login_theme_root(&self.config)
    }
}

fn with_layout(version: u32) -> ApplyLayout {
    ApplyLayout {
        apply_layout: true,
        layout_backup: Some(json!({ "version": version })),
        layout_revision: Some(u64::from(version)),
    }
}

#[test]
fn apply_keeps_the_first_layout_backup_and_revert_hands_it_back() {
    let lib = library();
    let (first, second) = (lib.add(), lib.add());
    let state = active::apply(&lib.root, &first, with_layout(1)).unwrap();
    assert_eq!(state.theme_id.as_deref(), Some(first.as_str()));
    assert!(state.layout_applied);
    assert_eq!(state.layout_revision_at_apply, Some(1));
    assert!(state.layout_backup.is_none());
    let revision = state.revision;

    let state = active::apply(&lib.root, &second, with_layout(2)).unwrap();
    assert_eq!(state.history, vec![first.clone()]);
    assert!(state.revision > revision);

    let state = active::revert(&lib.root).unwrap();
    assert_eq!(state.theme_id.as_deref(), Some(first.as_str()));
    assert!(state.history.is_empty());
    assert_eq!(state.layout_backup, Some(json!({ "version": 1 })));
    assert!(!state.layout_applied);

    let state = active::revert(&lib.root).unwrap();
    assert_eq!(state.theme_id, None);
    assert_eq!(state.layout_backup, None);
}

#[test]
fn apply_without_layout_leaves_the_backup_alone() {
    let lib = library();
    let theme = lib.add();
    let state = active::apply(&lib.root, &theme, ApplyLayout::default()).unwrap();
    assert!(!state.layout_applied);
    let state = active::reset(&lib.root).unwrap();
    assert_eq!(state.theme_id, None);
    assert_eq!(state.history, vec![theme.clone()]);
    assert_eq!(state.layout_backup, None);
    assert_eq!(active::active_id(&lib.root).unwrap(), None);
}

#[test]
fn reset_returns_the_backup_and_keeps_history() {
    let lib = library();
    let theme = lib.add();
    active::apply(&lib.root, &theme, with_layout(5)).unwrap();
    let state = active::reset(&lib.root).unwrap();
    assert_eq!(state.theme_id, None);
    assert_eq!(state.history, vec![theme]);
    assert_eq!(state.layout_backup, Some(json!({ "version": 5 })));
    assert!(active::read(&lib.root).unwrap().layout_backup.is_none());
}

#[test]
fn revert_skips_deleted_themes_and_history_is_bounded() {
    let lib = library();
    let themes: Vec<String> = (0..MAX_HISTORY + 2).map(|_| lib.add()).collect();
    for theme in &themes {
        active::apply(&lib.root, theme, ApplyLayout::default()).unwrap();
    }
    let state = active::read(&lib.root).unwrap();
    assert_eq!(state.history.len(), MAX_HISTORY);
    assert_eq!(state.history[0], themes[themes.len() - 2]);

    store::delete(&lib.root, &themes[themes.len() - 2]).unwrap();
    let state = active::revert(&lib.root).unwrap();
    assert_eq!(
        state.theme_id.as_deref(),
        Some(themes[themes.len() - 3].as_str())
    );
}

#[test]
fn apply_rejects_unknown_themes_and_bad_backups() {
    let lib = library();
    let theme = lib.add();
    assert_eq!(
        active::apply(&lib.root, "t0000000000000000", ApplyLayout::default())
            .unwrap_err()
            .code,
        codes::NOT_FOUND
    );
    let bad = ApplyLayout {
        apply_layout: true,
        layout_backup: Some(json!([1, 2])),
        layout_revision: None,
    };
    assert_eq!(
        active::apply(&lib.root, &theme, bad).unwrap_err().code,
        codes::LAYOUT_BACKUP_INVALID
    );
    assert_eq!(active::active_id(&lib.root).unwrap(), None);
}

#[test]
fn delete_removes_the_directory_and_forget_cleans_history() {
    let lib = library();
    let (first, second) = (lib.add(), lib.add());
    active::apply(&lib.root, &first, ApplyLayout::default()).unwrap();
    active::apply(&lib.root, &second, ApplyLayout::default()).unwrap();
    store::delete(&lib.root, &first).unwrap();
    active::forget(&lib.root, &first).unwrap();
    assert!(active::read(&lib.root).unwrap().history.is_empty());
    assert_eq!(store::list(&lib.root, None).unwrap().len(), 1);
    assert_eq!(
        store::delete(&lib.root, &first).unwrap_err().code,
        codes::NOT_FOUND
    );
    assert_eq!(
        store::delete(&lib.root, "..").unwrap_err().code,
        codes::ID_INVALID
    );
    let listed = store::list(&lib.root, Some(&second)).unwrap();
    assert!(listed[0].active);
}

#[test]
fn corrupt_meta_is_skipped_by_list_and_reported_by_load() {
    let lib = library();
    let theme = lib.add();
    std::fs::write(lib.root.join(&theme).join("meta.json"), b"{").unwrap();
    assert!(store::list(&lib.root, None).unwrap().is_empty());
    assert_eq!(
        store::load_payload(&lib.root, &theme, 0).unwrap_err().code,
        codes::STORE_CORRUPT
    );
}

#[test]
fn load_payload_with_layout_only_fills_the_active_theme() {
    let lib = library();
    let (first, second) = (lib.add(), lib.add());
    active::apply(&lib.root, &first, with_layout(9)).unwrap();
    let state = active::read(&lib.root).unwrap();
    let payload = store::load_payload_with_layout(&lib.root, &first, &state).unwrap();
    assert!(payload.layout_applied);
    assert_eq!(payload.layout_revision_at_apply, Some(9));
    assert_eq!(payload.revision, state.revision);
    let other = store::load_payload_with_layout(&lib.root, &second, &state).unwrap();
    assert!(!other.layout_applied);
    assert_eq!(other.layout_revision_at_apply, None);

    active::revert(&lib.root).unwrap();
    let state = active::apply(&lib.root, &first, ApplyLayout::default()).unwrap();
    let payload = store::load_payload_with_layout(&lib.root, &first, &state).unwrap();
    assert!(!payload.layout_applied);
    assert_eq!(payload.layout_revision_at_apply, None);
}

#[test]
fn summary_flags_low_contrast_from_the_import_report() {
    use super::constants::META_FILE;
    use super::report::ContrastResult;
    let lib = library();
    let theme = lib.add();
    let dir = lib.root.join(&theme);
    let mut meta = store::read_meta(&dir).unwrap();
    let result = |passed: bool| ContrastResult {
        mode: "light".into(),
        foreground: "--text-primary".into(),
        background: "--surface-1".into(),
        ratio: Some(if passed { 7.0 } else { 2.0 }),
        minimum: 4.5,
        passed,
    };
    let low_contrast = |meta: &super::report::ThemeMeta| {
        store::write_json(&dir.join(META_FILE), meta).unwrap();
        store::summary(&lib.root, &theme, None)
            .unwrap()
            .low_contrast
    };
    meta.report.contrast = vec![result(true)];
    assert!(!low_contrast(&meta));
    meta.report.contrast.push(result(false));
    assert!(low_contrast(&meta));
}

#[test]
fn read_range_checks_bounds() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("blob.bin");
    std::fs::write(&path, b"0123456789").unwrap();
    let invalid =
        |offset: u64, length: u64| store::read_range(&path, offset, length).unwrap_err().code;
    assert_eq!(invalid(0, 0), codes::READ_RANGE_INVALID);
    assert_eq!(
        invalid(0, MAX_ASSET_READ_BYTES + 1),
        codes::READ_RANGE_INVALID
    );
    assert_eq!(invalid(11, 1), codes::READ_RANGE_INVALID);
    assert!(store::read_range(&path, 10, 1).unwrap().is_empty());
    assert_eq!(store::read_range(&path, 8, 5).unwrap(), b"89");
    assert_eq!(
        store::read_range(&path, 0, MAX_ASSET_READ_BYTES).unwrap(),
        b"0123456789"
    );
}
