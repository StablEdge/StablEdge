//! 缓存目录这一层（`cache.rs`）的单元测试：文件名、安装包形状、落盘、清理、核对哈希。
//! 登记和安装交付的用例在 `tests.rs`，和退出安装闸门接在一起的在 `gate_tests.rs`。

use std::fs;

use crate::update_exit_install::verify;

use super::cache;
use super::constants::{INSTALLER_FILE_PREFIX, INSTALLER_FILE_SUFFIX, PARTIAL_FILE_SUFFIX};
use super::tests::{file_name, store, INSTALLER_BYTES, OTHER_VERSION, VERSION};

/// `abc` 的 SHA-256（FIPS 180-2 附录里的示例）。
const ABC_SHA256: &str = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const UNRELATED_FILE: &str = "notes.txt";

#[test]
fn file_name_carries_the_version() {
    assert_eq!(
        cache::installer_file_name(VERSION),
        Some(format!(
            "{INSTALLER_FILE_PREFIX}{VERSION}{INSTALLER_FILE_SUFFIX}"
        ))
    );
    assert!(cache::installer_file_name("0.4.6-beta.1+build5").is_some());
}

#[test]
fn file_name_rejects_versions_that_could_leave_the_directory() {
    for version in ["", "..\\evil", "../evil", "0.4.6 x", "0.4.6:alt", "C:0"] {
        assert_eq!(cache::installer_file_name(version), None, "{version:?}");
    }
}

#[test]
fn only_executables_count_as_installers() {
    assert!(cache::is_installer(INSTALLER_BYTES));
    assert!(!cache::is_installer(b"PK\x03\x04 zip archive"));
    assert!(!cache::is_installer(b""));
}

#[test]
fn sha256_matches_the_reference_vector() {
    assert_eq!(cache::sha256_hex_of(b"abc"), ABC_SHA256);
}

#[test]
fn store_writes_the_package_and_records_its_hash() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut swept = false;

    let package = store(&mut swept, dir.path(), VERSION);

    assert!(swept);
    assert_eq!(package.version, VERSION);
    assert_eq!(package.path, dir.path().join(file_name(VERSION)));
    assert_eq!(package.sha256, cache::sha256_hex_of(INSTALLER_BYTES));
    assert_eq!(package.size_bytes, INSTALLER_BYTES.len() as u64);
    assert_eq!(fs::read(&package.path).expect("read back"), INSTALLER_BYTES);
    assert_eq!(
        verify::sha256_hex(&package.path).expect("hash file"),
        package.sha256
    );
    let partial = dir
        .path()
        .join(format!("{}{PARTIAL_FILE_SUFFIX}", file_name(VERSION)));
    assert!(!partial.exists());
}

#[test]
fn store_replaces_older_packages_but_leaves_other_files_alone() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut swept = false;
    let old = store(&mut swept, dir.path(), VERSION);
    let half_written = dir
        .path()
        .join(format!("{}{PARTIAL_FILE_SUFFIX}", file_name(OTHER_VERSION)));
    fs::write(&half_written, b"MZ half").expect("write partial");
    let unrelated = dir.path().join(UNRELATED_FILE);
    fs::write(&unrelated, b"keep me").expect("write unrelated");

    let new = store(&mut swept, dir.path(), OTHER_VERSION);

    assert!(!old.path.exists());
    assert!(!half_written.exists());
    assert!(new.path.exists());
    assert!(unrelated.exists());
}

#[test]
fn startup_sweep_removes_leftovers_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let leftover = dir.path().join(file_name(VERSION));
    fs::write(&leftover, INSTALLER_BYTES).expect("write leftover");
    let unrelated = dir.path().join(UNRELATED_FILE);
    fs::write(&unrelated, b"keep me").expect("write unrelated");
    let mut swept = false;

    cache::sweep_leftovers_with(&mut swept, dir.path());

    assert!(swept);
    assert!(!leftover.exists());
    assert!(unrelated.exists());
}

#[test]
fn startup_sweep_never_runs_after_a_store() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut swept = false;
    let package = store(&mut swept, dir.path(), VERSION);

    cache::sweep_leftovers_with(&mut swept, dir.path());

    assert!(package.path.exists());
}

#[test]
fn file_matches_detects_changed_and_missing_files() {
    let dir = tempfile::tempdir().expect("tempdir");
    let mut swept = false;
    let package = store(&mut swept, dir.path(), VERSION);

    assert!(cache::file_matches(&package.path, &package.sha256));
    assert!(cache::file_matches(
        &package.path,
        &package.sha256.to_uppercase()
    ));

    fs::write(&package.path, b"MZ tampered").expect("tamper");
    assert!(!cache::file_matches(&package.path, &package.sha256));

    fs::remove_file(&package.path).expect("remove");
    assert!(!cache::file_matches(&package.path, &package.sha256));
}

#[test]
fn staging_file_shape_is_narrow() {
    assert!(cache::is_staging_file(&file_name(VERSION)));
    assert!(cache::is_staging_file(&format!(
        "{}{PARTIAL_FILE_SUFFIX}",
        file_name(VERSION)
    )));
    assert!(!cache::is_staging_file(UNRELATED_FILE));
    assert!(!cache::is_staging_file("StablEdge_0.4.6_x64-setup.exe"));
}
