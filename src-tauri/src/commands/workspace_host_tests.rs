//! 删项目 / 转联调组主体里不依赖 `AppState` 的部分：错误文案与对话文件清理。
use super::*;

#[test]
fn op_errors_read_like_the_window_command_errors() {
    let error = WorkspaceHostError::op("delete.records", "db locked");
    assert_eq!(error.message(), "delete.records: db locked");
    let member = WorkspaceHostError::MemberInvalid("联调组至少需要 2 个成员项目".into());
    assert_eq!(member.message(), "联调组至少需要 2 个成员项目");
}

#[test]
fn thread_files_are_removed_and_missing_ones_are_fine() {
    let dir = tempfile::tempdir().expect("dir");
    let root = dir.path();
    std::fs::create_dir_all(root.join("t1").join("attachments")).expect("thread dir");
    for suffix in THREAD_FILE_SUFFIXES {
        std::fs::write(root.join(format!("t1{suffix}")), b"{}").expect("thread file");
    }
    std::fs::write(root.join("t2.json"), b"{}").expect("other thread");

    delete_thread_files(root, "t1");
    assert!(!root.join("t1").exists());
    for suffix in THREAD_FILE_SUFFIXES {
        assert!(!root.join(format!("t1{suffix}")).exists(), "{suffix}");
    }
    assert!(root.join("t2.json").exists(), "other threads stay");

    // 再删一次（或对话从来没有文件）不报错。
    delete_thread_files(root, "t1");
    delete_thread_files(root, "never");
}

#[test]
fn projects_without_a_local_directory_have_no_grants_to_revoke() {
    // 远程 / 联调组项目没有 `local_path`：不起后台撤销。
    revoke_sandbox_grants(None);
}
