//! terminal 日志子树：私有目录里唯一对 Agent 只读开放的位置，写入与其它私有内容照旧拒绝。

use super::*;
use crate::terminal::constants::LOG_DIR_COMPONENTS;

fn log_dir(root: &Path) -> PathBuf {
    LOG_DIR_COMPONENTS
        .iter()
        .fold(root.to_path_buf(), |dir, seg| dir.join(seg))
}

fn project(tmp: &Path) -> PathBuf {
    tmp.join("projects").join("proj")
}

fn guard_with_log(tmp: &Path) -> (FileSecurityGuard, PathBuf) {
    let kb = tmp.join("kb");
    std::fs::create_dir_all(&kb).unwrap();
    let dir = log_dir(&project(tmp));
    std::fs::create_dir_all(&dir).unwrap();
    let log = dir.join("oneshot-call_1.txt");
    std::fs::write(&log, "line 1\nFINAL ERROR\n").unwrap();
    (
        make_restricted_guard(tmp, &kb, &tmp.join("conversations")),
        log,
    )
}

fn read_options() -> FileReadRangeOptions {
    FileReadRangeOptions {
        offset: 0,
        limit: None,
        max_bytes: FILE_READ_RANGE_MAX_BYTES,
        bounded: true,
    }
}

#[tokio::test]
async fn terminal_log_is_readable_and_listable() {
    let tmp = tempdir().expect("tempdir");
    let (guard, log) = guard_with_log(tmp.path());
    let path = log.to_str().unwrap();

    assert!(guard.validate_read_path_for_thread(path, None).is_ok());
    let read = guard
        .read_file_range_with_encoding(path, None, None, read_options())
        .await
        .expect("read terminal log");
    assert!(read.content.contains("FINAL ERROR"));

    let dir = log.parent().unwrap().to_str().unwrap().to_string();
    let listed = guard
        .list_dir_bounded(&dir, false, None, 1, 10)
        .await
        .expect("list terminal log dir");
    assert_eq!(listed.entries.len(), 1);

    let parent = guard
        .list_dir_bounded(project(tmp.path()).to_str().unwrap(), true, None, 4, 50)
        .await
        .expect("list project");
    assert!(
        parent.entries.is_empty(),
        "listing above the private dir still hides it"
    );
}

#[tokio::test]
async fn terminal_log_stays_read_only() {
    let tmp = tempdir().expect("tempdir");
    let (guard, log) = guard_with_log(tmp.path());
    let path = log.to_str().unwrap();

    assert!(guard.validate_path_for_thread(path, None).is_err());
    assert!(guard
        .write_file_bytes(path, b"tampered", None)
        .await
        .is_err());
    assert_eq!(
        std::fs::read_to_string(&log).unwrap(),
        "line 1\nFINAL ERROR\n"
    );
}

#[tokio::test]
async fn other_private_paths_stay_hidden_from_reads() {
    let tmp = tempdir().expect("tempdir");
    let (guard, _log) = guard_with_log(tmp.path());
    let private = project(tmp.path()).join(LOG_DIR_COMPONENTS[0]);
    let cases = [
        private.join("secret.txt"),
        private.join(LOG_DIR_COMPONENTS[1]).join("other.txt"),
        private.clone(),
        project(tmp.path()).join(".sd").join("x.txt"),
    ];
    for case in cases {
        if let Some(parent) = case.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        if case.extension().is_some() {
            std::fs::write(&case, "secret").unwrap();
        }
        assert!(
            guard
                .validate_read_path_for_thread(case.to_str().unwrap(), None)
                .is_err(),
            "{} must stay private",
            case.display()
        );
    }
}

#[test]
fn read_exemption_matches_exact_subtree_only() {
    let base = Path::new(r"C:\ws");
    let allowed = log_dir(base).join("term-1.txt");
    assert!(!FileSecurityGuard::path_has_private_data_component_for_read(&allowed));
    assert!(!FileSecurityGuard::path_has_private_data_component_for_read(&log_dir(base)));

    let upper = base
        .join(LOG_DIR_COMPONENTS[0].to_uppercase())
        .join(LOG_DIR_COMPONENTS[1].to_uppercase())
        .join(LOG_DIR_COMPONENTS[2].to_uppercase())
        .join("x.txt");
    assert!(!FileSecurityGuard::path_has_private_data_component_for_read(&upper));

    let lookalike = base
        .join(LOG_DIR_COMPONENTS[0])
        .join(LOG_DIR_COMPONENTS[1])
        .join(format!("{}_evil", LOG_DIR_COMPONENTS[2]))
        .join("x.txt");
    assert!(FileSecurityGuard::path_has_private_data_component_for_read(
        &lookalike
    ));

    let nested_private = log_dir(base).join(".sd").join("x.txt");
    assert!(FileSecurityGuard::path_has_private_data_component_for_read(
        &nested_private
    ));

    // 写入口径不受豁免影响。
    assert!(FileSecurityGuard::path_has_private_data_component(&allowed));
}

/// 子目录里跑的命令不把日志散落到 `<子目录>/.stabledge`，统一回到对话的项目根。
#[test]
fn log_root_ignores_command_subdirectory() {
    let tmp = tempdir().expect("tempdir");
    let (guard, _log) = guard_with_log(tmp.path());
    let thread = "thread-log-root-subdir";
    let logical = guard.logical_cwd_for_thread(Some(thread));
    let sub = tmp.path().join("elsewhere").join("pkg");

    assert_eq!(
        guard.terminal_log_root_for_thread(&sub, Some(thread)),
        logical
    );
    assert_eq!(
        guard.terminal_log_root_for_thread(&sub, None),
        guard.logical_cwd_for_thread(None)
    );
}

/// 工作树会被回收：里面跑的命令日志写回原项目，其它窗口才找得到。
#[test]
fn log_root_maps_worktree_back_to_the_logical_project() {
    let tmp = tempdir().expect("tempdir");
    let (guard, _log) = guard_with_log(tmp.path());
    let wt = tmp.path().join("worktrees").join("log-root");
    std::fs::create_dir_all(wt.join("src")).unwrap();
    let thread = "thread-log-root-worktree";
    let logical = guard.logical_cwd_for_thread(Some(thread));

    crate::git_worktree::set_session_for_test(
        thread,
        Some(crate::git_worktree::WorktreeOverlay {
            parent_thread_id: thread.into(),
            origin_root: project(tmp.path()),
            project_root: wt.clone(),
            worktree_dir: wt.clone(),
            repo_root: project(tmp.path()),
            branch: "stabledge/log".into(),
            base: "0".into(),
            session_thread_id: Some(thread.into()),
        }),
    );
    let root = guard.terminal_log_root_for_thread(&wt.join("src"), Some(thread));
    crate::git_worktree::set_session_for_test(thread, None);

    assert_eq!(root, logical);
    assert_ne!(root, FileSecurityGuard::norm(&wt));
}

#[test]
fn readable_log_path_detection_excludes_ordinary_and_other_private_paths() {
    let base = Path::new(r"C:\ws");
    assert!(FileSecurityGuard::is_agent_readable_log_path(&log_dir(
        base
    )));
    assert!(FileSecurityGuard::is_agent_readable_log_path(
        &log_dir(base).join("oneshot-a.txt")
    ));
    assert!(!FileSecurityGuard::is_agent_readable_log_path(
        &base.join("src")
    ));
    assert!(!FileSecurityGuard::is_agent_readable_log_path(
        &base.join(LOG_DIR_COMPONENTS[0]).join("secret.txt")
    ));
    assert!(!FileSecurityGuard::is_agent_readable_log_path(
        &log_dir(base).join(".sd")
    ));
}
