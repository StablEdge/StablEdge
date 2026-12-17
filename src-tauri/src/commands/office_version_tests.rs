use super::{codes, validate_readable, validate_writable};
use crate::office_version::{list_all_versions, record_current_version, OfficeVersionRecordInput};
use crate::security::fs_guard::{FileSecurityGuard, PRIVATE_DATA_DIR};
use crate::security::user_config::{AccessScope, UserConfig};
use std::path::{Path, PathBuf};

const OP: &str = "office_version_test";
const MANUAL_THREAD_ID: &str = "office-manual";
const DOC_NAME: &str = "report.docx";

/// 临时布局：账号目录、Projects home、一个活动项目，以及一个不属于任何项目的目录。
struct Layout {
    _tmp: tempfile::TempDir,
    user_root: PathBuf,
    project: PathBuf,
    outside: PathBuf,
}

fn layout() -> Layout {
    let tmp = tempfile::tempdir().expect("tempdir");
    let user_root = tmp.path().join("user");
    let project = tmp.path().join("project-a");
    let outside = tmp.path().join("outside");
    let dirs = [
        user_root.join("kb"),
        tmp.path().join("projects"),
        project.clone(),
        outside.clone(),
    ];
    for dir in &dirs {
        std::fs::create_dir_all(dir).expect("mkdir");
    }
    Layout {
        user_root,
        project,
        outside,
        _tmp: tmp,
    }
}

fn guard(layout: &Layout, scope: AccessScope) -> FileSecurityGuard {
    let mut config = UserConfig::default_config(&layout.user_root);
    config.access_scope = scope;
    config.knowledge_base_path = layout.user_root.join("kb");
    config.workspace_paths = Vec::new();
    let conversations = layout.user_root.join("conversations");
    let mut guard = FileSecurityGuard::new(&config, &layout.user_root, &conversations);
    let projects_home = layout.user_root.parent().expect("parent").join("projects");
    guard.set_workspace_runtime(projects_home, Some(layout.project.clone()), true);
    guard
}

fn write_doc(dir: &Path) -> String {
    std::fs::create_dir_all(dir).expect("mkdir");
    let file = dir.join(DOC_NAME);
    std::fs::write(&file, b"docx-bytes").expect("write doc");
    file.to_string_lossy().to_string()
}

fn record_manual_version(user_root: &Path, path: &str) {
    record_current_version(
        user_root,
        OfficeVersionRecordInput {
            path: path.to_string(),
            thread_id: MANUAL_THREAD_ID.to_string(),
            turn_id: None,
            tool_call_id: None,
            tool_name: "office_docx".to_string(),
            action_name: "manual_save".to_string(),
            before_hash: None,
        },
    )
    .expect("record")
    .expect("office record");
}

/// 无项目对话（全局模式）里直接打开的工作区外文件：保存记下的版本能列出来。
#[test]
fn full_scope_lists_versions_of_file_outside_workspace() {
    let layout = layout();
    let guard = guard(&layout, AccessScope::Full);
    let path = write_doc(&layout.outside);
    record_manual_version(&layout.user_root, &path);

    validate_readable(&guard, &path, OP).expect("full scope allows outside path");
    let versions = list_all_versions(&layout.user_root, &path).expect("list");
    assert_eq!(versions.len(), 1);
    assert_eq!(versions[0].thread_id, MANUAL_THREAD_ID);
    validate_writable(&guard, &path, OP).expect("full scope allows restoring outside path");
}

/// 受限模式：项目内照常放行，项目外的列版本与恢复都拒绝。
#[test]
fn restricted_scope_rejects_path_outside_projects() {
    let layout = layout();
    let guard = guard(&layout, AccessScope::Restricted);
    let inside = write_doc(&layout.project);
    let outside = write_doc(&layout.outside);

    validate_readable(&guard, &inside, OP).expect("project file is readable");
    validate_writable(&guard, &inside, OP).expect("project file is writable");

    let read_err = validate_readable(&guard, &outside, OP).expect_err("outside read denied");
    assert_eq!(read_err.code, codes::OFFICE_VERSION_FAILED);
    assert!(read_err.message.starts_with(OP), "{}", read_err.message);
    let write_err = validate_writable(&guard, &outside, OP).expect_err("outside restore denied");
    assert_eq!(write_err.code, codes::OFFICE_VERSION_FAILED);
}

/// 恢复会直接覆盖目标文件：私有数据目录即使在全局模式下也必须拒绝。
#[test]
fn restore_rejects_private_data_path_even_in_full_scope() {
    let layout = layout();
    let guard = guard(&layout, AccessScope::Full);
    let private = write_doc(&layout.outside.join(PRIVATE_DATA_DIR));

    let err = validate_writable(&guard, &private, OP).expect_err("private dir restore denied");
    assert_eq!(err.code, codes::OFFICE_VERSION_FAILED);
    assert!(validate_readable(&guard, &private, OP).is_err());
}

/// 全局模式下系统保护目录同样拒绝恢复（不落盘，路径不存在也照拦）。
#[cfg(target_os = "windows")]
#[test]
fn restore_rejects_protected_system_directory() {
    let layout = layout();
    let guard = guard(&layout, AccessScope::Full);
    let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string());
    let target = format!(r"{drive}\Windows\{DOC_NAME}");

    let err = validate_writable(&guard, &target, OP).expect_err("system dir restore denied");
    assert_eq!(err.code, codes::OFFICE_VERSION_FAILED);
}
