use std::path::{Path, PathBuf};

use chrono::TimeZone;

use super::*;

#[test]
fn default_name_has_prefix_stamp_and_extension() {
    let now = chrono::Local
        .with_ymd_and_hms(2025, 3, 4, 5, 6, 7)
        .single()
        .expect("valid local time");
    assert_eq!(
        default_file_name(&now),
        "stabledge-logs-20250304-050607.zip"
    );
}

#[test]
fn missing_extension_gets_zip() {
    assert_eq!(
        with_zip_extension(PathBuf::from("a/logs")),
        PathBuf::from("a/logs.zip")
    );
    assert_eq!(
        with_zip_extension(PathBuf::from("a/x.zip")),
        PathBuf::from("a/x.zip")
    );
}

#[test]
fn requested_dir_must_be_an_existing_absolute_dir() {
    assert_eq!(
        resolve_dir(Some(Path::new("relative/dir"))),
        Err(DirProblem::Invalid)
    );
    let missing = std::env::temp_dir().join("stabledge-diag-export-core-missing-dir");
    assert_eq!(resolve_dir(Some(&missing)), Err(DirProblem::Invalid));
    let existing = std::env::temp_dir();
    assert_eq!(resolve_dir(Some(&existing)), Ok(existing.clone()));
}

#[test]
fn default_dir_is_under_the_logs_dir() {
    let dir = default_dir();
    assert!(dir.starts_with(crate::observability::logs_dir()));
    assert!(dir.ends_with(BUNDLE_DEFAULT_SUBDIR));
}
