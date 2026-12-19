//! 产物登记按对话的白名单验路径：对话自己的项目根（`exec --cwd` 登记的目录、会话工作树）
//! 不在全局白名单里，路由已按对话解析过，登记再用全局口径就会拒掉（12-05 压测 356 次）。

use super::constants::SOURCE_GENERATED;
use super::{AgentOutputRecordRequest, AgentOutputService};
use crate::git_worktree::{set_session_for_test, WorktreeOverlay};
use crate::security::user_config::{AccessScope, UserConfig};
use crate::security::FileSecurityGuard;
use tempfile::tempdir;

const THREAD: &str = "thread-agent-output-own-root";

fn restricted_guard(user_root: &std::path::Path) -> FileSecurityGuard {
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Restricted;
    config.knowledge_base_path = user_root.join("kb");
    std::fs::create_dir_all(&config.knowledge_base_path).unwrap();
    let mut guard = FileSecurityGuard::new(&config, user_root, &user_root.join("conversations"));
    guard.set_workspace_runtime(user_root.join("projects"), None, true);
    guard
}

fn overlay(root: &std::path::Path) -> WorktreeOverlay {
    WorktreeOverlay {
        parent_thread_id: THREAD.into(),
        origin_root: root.to_path_buf(),
        project_root: root.to_path_buf(),
        worktree_dir: root.to_path_buf(),
        repo_root: root.to_path_buf(),
        branch: "stabledge/x".into(),
        base: "0".into(),
        session_thread_id: Some(THREAD.into()),
    }
}

#[test]
fn record_accepts_a_file_under_the_thread_own_root() {
    let dir = tempdir().unwrap();
    // 另起一个临时目录，免得落在账号目录底下被宿主的私有目录规则放行。
    let outside = tempdir().unwrap();
    let root = outside.path().join("work");
    let path = root.join("summary.xlsx");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(&path, "x").unwrap();
    let service =
        AgentOutputService::new(dir.path().to_path_buf(), dir.path().join("conversations"));
    let guard = restricted_guard(dir.path());
    let request = AgentOutputRecordRequest {
        idempotency_key: "thread-root".to_string(),
        path: path.to_string_lossy().to_string(),
        thread_id: THREAD.to_string(),
        turn_id: "turn-1".to_string(),
        stream_id: None,
        tool_call_id: None,
        title: None,
        description: None,
        source: SOURCE_GENERATED.to_string(),
        primary: true,
    };

    set_session_for_test(THREAD, Some(overlay(&root)));
    let recorded = service.record(request, &guard);
    set_session_for_test(THREAD, None);

    assert_eq!(recorded.unwrap().file_name, "summary.xlsx");
}
