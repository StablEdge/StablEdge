use super::*;

const TRACE_LINE: &str = concat!(
    r#"{"sessionId": "25576c", "runId": "thread-1", "hypothesisId": "PATH", "#,
    r#""location": "backend_proxy_model.py:run_stream", "message": "enter", "data": {}, "#,
    r#""timestamp": 1792000000000}"#,
    "\n"
);

fn dirs(dir: &Path) -> Vec<(LegacyLogLocation, PathBuf)> {
    vec![(LegacyLogLocation::TempParent, dir.to_path_buf())]
}

fn write_log(dir: &Path, content: &str) -> PathBuf {
    let path = dir.join(LEGACY_DEBUG_LOG_FILE);
    std::fs::write(&path, content).unwrap();
    path
}

#[test]
fn removes_trace_log_and_reports_freed_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let content = TRACE_LINE.repeat(3);
    let path = write_log(dir.path(), &content);
    let result = clean_in(&dirs(dir.path()));
    assert_eq!(result.outcome, LegacyLogCleanupOutcome::Removed);
    assert_eq!(result.freed_bytes, content.len() as u64);
    assert!(!path.exists());
}

#[test]
fn removes_log_whose_first_line_exceeds_probe_window() {
    let dir = tempfile::tempdir().unwrap();
    let long_data = "x".repeat(HEAD_PROBE_BYTES as usize * 2);
    let line = TRACE_LINE.replace(
        r#""data": {}"#,
        &format!(r#""data": {{"d": "{long_data}"}}"#),
    );
    let path = write_log(dir.path(), &line);
    assert_eq!(
        clean_in(&dirs(dir.path())).outcome,
        LegacyLogCleanupOutcome::Removed
    );
    assert!(!path.exists());
}

#[test]
fn keeps_file_with_unexpected_format() {
    let dir = tempfile::tempdir().unwrap();
    for content in [
        "user notes\n",
        "",
        r#"{"sessionId": "25576c", "runId": "x"}"#,
        r#"{"sessionId": "other", "runId": "", "hypothesisId": "", "location": "", "message": ""}"#,
    ] {
        let path = write_log(dir.path(), content);
        let result = clean_in(&dirs(dir.path()));
        assert_eq!(result.outcome, LegacyLogCleanupOutcome::Kept, "{content}");
        assert_eq!(result.freed_bytes, 0);
        assert!(path.exists());
    }
}

#[test]
fn leaves_directory_with_the_same_name_alone() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(LEGACY_DEBUG_LOG_FILE);
    std::fs::create_dir(&path).unwrap();
    assert_eq!(
        clean_in(&dirs(dir.path())).outcome,
        LegacyLogCleanupOutcome::Kept
    );
    assert!(path.is_dir());
}

#[test]
fn leaves_symlink_and_its_target_alone() {
    let dir = tempfile::tempdir().unwrap();
    let target_dir = tempfile::tempdir().unwrap();
    let target = write_log(target_dir.path(), TRACE_LINE);
    let link = dir.path().join(LEGACY_DEBUG_LOG_FILE);
    #[cfg(unix)]
    let linked = std::os::unix::fs::symlink(&target, &link);
    #[cfg(windows)]
    let linked = std::os::windows::fs::symlink_file(&target, &link);
    if linked.is_err() {
        // Windows 未开开发者模式时没有建符号链接的权限，无法构造这个场景。
        return;
    }
    assert_eq!(
        clean_in(&dirs(dir.path())).outcome,
        LegacyLogCleanupOutcome::Kept
    );
    assert!(std::fs::symlink_metadata(&link).is_ok());
    assert!(target.exists());
}

#[test]
fn missing_file_reports_not_found() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!any_present(&dirs(dir.path())));
    let result = clean_in(&dirs(dir.path()));
    assert_eq!(
        result,
        LegacyLogCleanup {
            outcome: LegacyLogCleanupOutcome::NotFound,
            freed_bytes: 0,
        }
    );
    assert_eq!(clean_in(&[]).outcome, LegacyLogCleanupOutcome::NotFound);
}

#[test]
fn aggregates_across_candidate_dirs() {
    let removed = tempfile::tempdir().unwrap();
    let kept = tempfile::tempdir().unwrap();
    let missing = tempfile::tempdir().unwrap();
    write_log(removed.path(), TRACE_LINE);
    write_log(kept.path(), "not a trace\n");
    let all = vec![
        (LegacyLogLocation::TempParent, missing.path().to_path_buf()),
        (LegacyLogLocation::TempParent, kept.path().to_path_buf()),
        (
            LegacyLogLocation::LocalAppData,
            removed.path().to_path_buf(),
        ),
    ];
    assert!(any_present(&all));
    let result = clean_in(&all);
    assert_eq!(result.outcome, LegacyLogCleanupOutcome::Removed);
    assert_eq!(result.freed_bytes, TRACE_LINE.len() as u64);
}

#[cfg(windows)]
#[test]
fn removal_failure_is_reported_without_error() {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 0x1;
    let dir = tempfile::tempdir().unwrap();
    let path = write_log(dir.path(), TRACE_LINE);
    // 模拟旧 sidecar 还开着文件：允许读，不允许删。
    let _held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)
        .unwrap();
    let result = clean_in(&dirs(dir.path()));
    assert_eq!(result.outcome, LegacyLogCleanupOutcome::Failed);
    assert_eq!(result.freed_bytes, 0);
    assert!(path.exists());
}

#[cfg(unix)]
#[test]
fn removal_failure_is_reported_without_error() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = write_log(dir.path(), TRACE_LINE);
    let read_only = std::fs::Permissions::from_mode(0o555);
    std::fs::set_permissions(dir.path(), read_only).unwrap();
    let result = clean_in(&dirs(dir.path()));
    std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
    if result.outcome == LegacyLogCleanupOutcome::Removed {
        // 以 root 运行时目录权限拦不住删除，无法构造这个场景。
        return;
    }
    assert_eq!(result.outcome, LegacyLogCleanupOutcome::Failed);
    assert_eq!(result.freed_bytes, 0);
    assert!(path.exists());
}

#[test]
fn candidate_dirs_start_from_temp_parent() {
    let dirs = candidate_dirs();
    let temp_parent = std::env::temp_dir().parent().map(Path::to_path_buf);
    assert_eq!(dirs.first().map(|(_, dir)| dir.clone()), temp_parent);
    assert!(dirs
        .iter()
        .all(|(_, dir)| !dir.as_os_str().is_empty() && dir.is_absolute()));
}
