//! 应用集成分支前的作用域校验：同项目放行、换了项目拒绝、组合项目的本地成员根放行，
//! 全局 / 未知 / SSH 一律拒绝；端到端确认拒绝时什么都没写（含 `commit=true`）。

use std::path::{Path, PathBuf};
use std::time::Duration;

use tempfile::tempdir;

use super::super::tests::{git, git_available, init_repo, overlay_dir};
use super::super::{acquire, branch_create, branch_merge, release, AcquireOutcome};
use super::*;
use crate::security::thread_scope::ScopeMember;
use crate::storage::db::constants::{WORKSPACE_KIND_LOCAL, WORKSPACE_KIND_SSH};

const THREAD: &str = "t-scope";
const SUBDIR: &str = "sub";

fn dir(path: &Path) -> PathBuf {
    std::fs::create_dir_all(path).unwrap();
    path.to_path_buf()
}

fn local(root: &Path) -> ThreadScope {
    ThreadScope::Local {
        root: root.to_path_buf(),
    }
}

fn member(name: &str, path: &Path, kind: &str) -> ScopeMember {
    ScopeMember {
        workspace_uuid: format!("ws-{name}"),
        name: name.to_string(),
        path: path.to_path_buf(),
        kind: kind.to_string(),
        ssh_profile_id: (kind == WORKSPACE_KIND_SSH).then(|| "profile".to_string()),
        role_description: String::new(),
    }
}

fn denied(result: Result<(), WorktreeError>) -> bool {
    matches!(result, Err(error) if error.code == ERROR_INTEGRATION_OUT_OF_SCOPE)
}

#[test]
fn same_project_root_and_subdirectory_are_allowed() {
    let project = tempdir().unwrap();
    let sub = dir(&project.path().join(SUBDIR));
    let scope = local(project.path());

    assert!(ensure_in_scope(project.path(), None, &scope, None).is_ok());
    assert!(ensure_in_scope(&sub, None, &scope, None).is_ok());
}

#[test]
fn moved_conversation_cannot_apply_into_the_old_project() {
    let (old_project, new_project) = (tempdir().unwrap(), tempdir().unwrap());
    let scope = local(new_project.path());

    assert!(denied(ensure_in_scope(
        old_project.path(),
        None,
        &scope,
        None
    )));
    // 卡片上另选当前项目里的目录也不行：原项目还在，集成分支仍属于它。
    let picked = Some(new_project.path());
    assert!(denied(ensure_in_scope(
        old_project.path(),
        picked,
        &scope,
        None
    )));
}

#[test]
fn sibling_directory_with_same_prefix_is_not_inside_the_project() {
    let parent = tempdir().unwrap();
    let project = dir(&parent.path().join("repo"));
    let sibling = dir(&parent.path().join("repo-extra"));

    assert!(denied(ensure_in_scope(
        &sibling,
        None,
        &local(&project),
        None
    )));
}

#[test]
fn composite_allows_local_member_roots_only() {
    let (front, back, other) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    let scope = ThreadScope::Composite {
        name: "group".to_string(),
        members: vec![
            member("front", front.path(), WORKSPACE_KIND_LOCAL),
            member("back", back.path(), WORKSPACE_KIND_SSH),
        ],
    };
    let in_front = dir(&front.path().join(SUBDIR));

    assert!(ensure_in_scope(front.path(), None, &scope, None).is_ok());
    assert!(ensure_in_scope(&in_front, None, &scope, None).is_ok());
    assert!(denied(ensure_in_scope(back.path(), None, &scope, None)));
    assert!(denied(ensure_in_scope(other.path(), None, &scope, None)));
}

#[test]
fn global_unknown_and_remote_scopes_are_denied() {
    let project = tempdir().unwrap();
    let remote = ThreadScope::Remote {
        profile_id: "profile".to_string(),
        root: project.path().to_string_lossy().into_owned(),
    };
    for scope in [ThreadScope::Global, ThreadScope::Unknown, remote] {
        assert!(denied(ensure_in_scope(project.path(), None, &scope, None)));
    }
}

#[test]
fn relocated_project_may_apply_into_a_picked_directory_in_scope() {
    let (gone_parent, project) = (tempdir().unwrap(), tempdir().unwrap());
    let gone = gone_parent.path().join("moved-away");
    let scope = local(project.path());

    assert!(ensure_in_scope(&gone, Some(project.path()), &scope, None).is_ok());
    let outside = tempdir().unwrap();
    assert!(denied(ensure_in_scope(
        &gone,
        Some(outside.path()),
        &scope,
        None
    )));
}

#[test]
fn conversation_worktree_maps_back_to_the_original_project() {
    let (project, worktree) = (tempdir().unwrap(), tempdir().unwrap());
    dir(&project.path().join(SUBDIR));
    let in_worktree = dir(&worktree.path().join(SUBDIR));
    let overlay = WorktreeOverlay {
        parent_thread_id: THREAD.to_string(),
        origin_root: project.path().to_path_buf(),
        project_root: worktree.path().to_path_buf(),
        worktree_dir: worktree.path().to_path_buf(),
        repo_root: worktree.path().to_path_buf(),
        branch: "stabledge/session".to_string(),
        base: "HEAD".to_string(),
        session_thread_id: Some(THREAD.to_string()),
    };
    let scope = local(project.path());

    assert!(ensure_in_scope(&in_worktree, None, &scope, Some(&overlay)).is_ok());
    assert!(denied(ensure_in_scope(&in_worktree, None, &scope, None)));
}

/// 建一条集成分支：一个任务分支改了 `app.txt`，合进集成分支。
async fn integrate(user_root: &Path, repo: &Path) {
    branch_create(user_root, THREAD, repo, "a", None, false, None)
        .await
        .unwrap();
    let acquired = match acquire(user_root, THREAD, repo, Some("a"), None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    };
    std::fs::write(overlay_dir(&acquired.scope_id).join("app.txt"), "from a\n").unwrap();
    release(user_root, &acquired.scope_id, true, "work")
        .await
        .unwrap();
    branch_merge(user_root, THREAD, None, "a", "")
        .await
        .unwrap();
}

#[tokio::test]
async fn apply_in_scope_refuses_old_project_before_writing_and_allows_current() {
    if !git_available() {
        return;
    }
    let (user_root, repo, moved_to) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let (u, r) = (user_root.path(), repo.path());
    integrate(u, r).await;
    let head = git(r, &["rev-parse", "HEAD"]);

    for commit in [false, true] {
        let options = ApplyOptions {
            commit,
            ..ApplyOptions::default()
        };
        let error = apply_in_scope(u, THREAD, &local(moved_to.path()), options)
            .await
            .unwrap_err();
        assert_eq!(error.code, ERROR_INTEGRATION_OUT_OF_SCOPE);
    }
    assert_eq!(
        std::fs::read_to_string(r.join("app.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "base\n"
    );
    assert_eq!(git(r, &["rev-parse", "HEAD"]), head);

    let applied = apply_in_scope(u, THREAD, &local(r), ApplyOptions::default())
        .await
        .unwrap();
    assert!(matches!(applied, ApplyOutcome::Applied { .. }));
    assert_eq!(
        std::fs::read_to_string(r.join("app.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "from a\n"
    );
}
