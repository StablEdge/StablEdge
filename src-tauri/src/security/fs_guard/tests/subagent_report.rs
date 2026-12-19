//! 子代理报告目录：只放行本对话读取，文件通道一律不能写（方案 §2.1）。

use super::*;
use crate::security::subagent_report::{
    reports_dir, ERROR_OTHER_THREAD, ERROR_READ_ONLY, SUBAGENT_REPORTS_DIR,
};

fn guard_with_report(tmp: &Path) -> (FileSecurityGuard, PathBuf) {
    let kb = tmp.join("kb");
    let conv = tmp.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let dir = reports_dir(&conv, "t-1");
    std::fs::create_dir_all(&dir).unwrap();
    let report = dir.join("toolu_1.md");
    std::fs::write(&report, "# 报告\n").unwrap();
    (make_restricted_guard(tmp, &kb, &conv), report)
}

#[test]
fn report_is_readable_by_owner_thread_only() {
    let tmp = tempdir().expect("tempdir");
    // macOS tempdir 在 /var（→ /private/var）下，根不先规范化会与 scope 前缀失配。
    let (guard, report) = guard_with_report(&FileSecurityGuard::norm(tmp.path()));
    let path = report.to_str().unwrap();

    assert!(guard.validate_path_for_thread(path, Some("t-1")).is_ok());
    // 宿主内部调用不带 thread_id，沿用对话目录的既有豁免。
    assert!(guard.validate_path(path).is_ok());

    let err = guard
        .validate_path_for_thread(path, Some("t-2"))
        .expect_err("another thread must not read the report");
    let message = err.to_string();
    assert!(message.contains(ERROR_OTHER_THREAD));
    // 文案带上所属对话，并指明「另存到工作区」这条路。
    assert!(message.contains("t-1"), "{message}");
    assert!(message.contains("save_report"), "{message}");
    assert_eq!(
        guard.classify_resolved_path_for_thread(&report, Some("t-2")),
        PathDecision::Deny
    );
    assert_eq!(
        guard.classify_resolved_path_for_thread(&report, Some("t-1")),
        PathDecision::Allow
    );
}

#[test]
fn other_conversation_dirs_keep_existing_behavior() {
    let tmp = tempdir().expect("tempdir");
    let (guard, _report) = guard_with_report(tmp.path());
    let input = tmp
        .path()
        .join("conversations")
        .join("t-1")
        .join("in")
        .join("a.png");
    std::fs::create_dir_all(input.parent().unwrap()).unwrap();
    std::fs::write(&input, b"png").unwrap();
    assert!(guard
        .validate_path_for_thread(input.to_str().unwrap(), Some("t-2"))
        .is_ok());
    assert_eq!(
        guard.subagent_report_owner(&input),
        None,
        "only {SUBAGENT_REPORTS_DIR} is thread-scoped"
    );
}

#[tokio::test]
async fn file_channel_cannot_write_reports() {
    let tmp = tempdir().expect("tempdir");
    let (guard, report) = guard_with_report(tmp.path());
    let err = guard
        .write_file_bytes(report.to_str().unwrap(), b"tampered", Some("t-1"))
        .await
        .expect_err("reports are read-only for the file channel");
    assert!(err.to_string().contains(ERROR_READ_ONLY));
    assert_eq!(std::fs::read_to_string(&report).unwrap(), "# 报告\n");

    let fresh = report.with_file_name("new.md");
    assert!(guard
        .write_file_bytes(fresh.to_str().unwrap(), b"x", Some("t-1"))
        .await
        .is_err());
    assert!(!fresh.exists());
}
