use std::path::Path;

use super::*;
use crate::security::user_config::AccessScope;
use crate::security::UserConfig;

const OP: &str = "office_core_test";

/// 受限档：只放行 `user_root`（含对话目录、知识库）与工作区。
fn restricted_guard(user_root: &Path) -> FileSecurityGuard {
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = user_root.join("kb");
    config.workspace_paths = Vec::new();
    let conversations = user_root.join("conversations");
    let mut guard = FileSecurityGuard::new(&config, user_root, &conversations);
    guard.set_workspace_runtime(user_root.join("projects"), None, true);
    guard
}

#[test]
fn kind_follows_the_extension_case_insensitively() {
    assert_eq!(OfficeKind::of_path("a.docx"), Some(OfficeKind::Docx));
    assert_eq!(OfficeKind::of_path("C:/x/B.XLSX"), Some(OfficeKind::Xlsx));
    assert_eq!(
        OfficeKind::of_path("/home/u/deck.Pptx"),
        Some(OfficeKind::Pptx)
    );
    for path in ["a.doc", "a.xls", "a.pdf", "docx", ""] {
        assert_eq!(OfficeKind::of_path(path), None, "{path}");
    }
    assert_eq!(OfficeKind::Docx.as_str(), "docx");
    assert_eq!(OfficeKind::Xlsx.as_str(), "xlsx");
    assert_eq!(OfficeKind::Pptx.as_str(), "pptx");
}

#[test]
fn checks_outside_the_scope_fail_with_the_version_code() {
    let root = tempfile::tempdir().expect("root");
    let elsewhere = tempfile::tempdir().expect("elsewhere");
    let guard = restricted_guard(root.path());
    let file = elsewhere.path().join("report.docx");
    std::fs::write(&file, b"docx").expect("write");
    let path = file.to_string_lossy().into_owned();
    for error in [
        validate_readable(&guard, &path, OP).expect_err("read outside scope"),
        validate_writable(&guard, &path, OP).expect_err("write outside scope"),
    ] {
        assert_eq!(error.code, codes::OFFICE_VERSION_FAILED);
        assert!(error.message.starts_with(OP), "{}", error.message);
    }
}

#[test]
fn version_failed_prefixes_the_operation() {
    let error = version_failed(OP, "boom");
    assert_eq!(error.code, codes::OFFICE_VERSION_FAILED);
    assert_eq!(error.message, format!("{OP}: boom"));
}
