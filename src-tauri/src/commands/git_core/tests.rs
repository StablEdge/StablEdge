use std::sync::Arc;

use serde_json::json;

use super::*;
use crate::commands::git::{project_runtime, with_nested_repos, workspace_roots};
use crate::git_ops::REASON_PUSH;
use crate::git_status::member_scope::same_canonical_dir;
use crate::host::events::EmitTarget;
use crate::host::test_support::{install_loopback, LoopbackEvents};
use crate::storage::workspace_ops::{register_workspace, set_active_uuid};

#[test]
fn repo_changed_goes_through_the_host_context_to_every_target() {
    let events = Arc::new(LoopbackEvents::default());
    let _guard = install_loopback(events.clone());
    emit_repo_changed("/repo", REASON_PUSH);
    let sent = events.sent();
    assert_eq!(sent.len(), 1);
    let (target, event, payload) = &sent[0];
    assert_eq!(*target, EmitTarget::All);
    assert_eq!(event, events::GIT_REPO_CHANGED);
    assert_eq!(*payload, json!({ "root": "/repo", "reason": REASON_PUSH }));
}

#[test]
fn resource_dir_comes_from_host_paths() {
    let _guard = install_loopback(Arc::new(LoopbackEvents::default()));
    // 回环上下文的路径实现没有资源目录：取不到时交给 git_ops 按无资源目录处理（与 tauri 取失败同）。
    assert_eq!(resource_dir(), None);
}

#[test]
fn project_scope_uses_the_given_uuid_or_the_persisted_active_project() {
    let user_root = tempfile::tempdir().unwrap();
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    let a = register_workspace(user_root.path(), first.path().to_path_buf(), None).unwrap();
    let b = register_workspace(user_root.path(), second.path().to_path_buf(), None).unwrap();
    set_active_uuid(user_root.path(), Some(&a.uuid)).unwrap();

    let active = workspace_roots(project_runtime(user_root.path(), None));
    assert_eq!(active.len(), 1);
    assert!(same_canonical_dir(&active[0], first.path()));

    let named = workspace_roots(project_runtime(user_root.path(), Some(&b.uuid)));
    assert_eq!(named.len(), 1);
    assert!(same_canonical_dir(&named[0], second.path()));
}

#[test]
fn project_scope_adds_nested_repositories() {
    let user_root = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let nested = project.path().join("sub");
    std::fs::create_dir_all(nested.join(".git")).unwrap();
    let row = register_workspace(user_root.path(), project.path().to_path_buf(), None).unwrap();
    let workspace = workspace_roots(project_runtime(user_root.path(), Some(&row.uuid)));
    let allowed = with_nested_repos(workspace.clone());
    assert_eq!(workspace.len(), 1);
    assert!(allowed.len() >= workspace.len());
    assert!(allowed
        .iter()
        .any(|root| same_canonical_dir(root, project.path())));
}
