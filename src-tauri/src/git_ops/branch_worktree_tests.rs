//! 分支工作树的真实仓库测试。

use std::path::{Path, PathBuf};

use super::*;
use crate::git_ops::activity::{ActivityKind, RunningUnit};
use crate::git_ops::switch::{DirtyStrategy, SwitchBranchRequest};
use crate::git_ops::workflow;

fn git(root: &Path, args: &[&str]) -> String {
    let mut command = std::process::Command::new("git");
    command.current_dir(root).args(args);
    crate::process::no_window::apply_std(&mut command);
    let out = command.output().expect("run git");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn git_available() -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("--version");
    crate::process::no_window::apply_std(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

struct Fixture {
    _dir: tempfile::TempDir,
    repo: PathBuf,
    user_root: PathBuf,
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    let user_root = dir.path().join("user");
    std::fs::create_dir_all(&repo).unwrap();
    std::fs::create_dir_all(&user_root).unwrap();
    git(&repo, &["init", "-b", "main"]);
    git(&repo, &["config", "core.autocrlf", "false"]);
    git(&repo, &["config", "user.name", "t"]);
    git(&repo, &["config", "user.email", "t@example.invalid"]);
    std::fs::write(repo.join("app.txt"), "base\n").unwrap();
    git(&repo, &["add", "app.txt"]);
    git(&repo, &["commit", "-m", "base"]);
    git(&repo, &["branch", "feature/login"]);
    Fixture {
        _dir: dir,
        repo,
        user_root,
    }
}

fn open_req(branch: &str, create: bool) -> OpenBranchWorktreeRequest {
    OpenBranchWorktreeRequest {
        branch: branch.into(),
        create,
        track: None,
    }
}

#[tokio::test]
async fn open_reuse_bind_and_close_keep_the_user_branch() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let allowed = vec![f.repo.clone()];
    let opened = open_branch(
        &f.repo,
        &allowed,
        &f.user_root,
        &open_req("feature/login", false),
    )
    .await
    .expect("open");
    assert!(!opened.reused);
    let dir = PathBuf::from(&opened.worktree.dir);
    assert_eq!(git(&dir, &["branch", "--show-current"]), "feature/login");
    assert_eq!(git(&f.repo, &["branch", "--show-current"]), "main");

    let again = open_branch(
        &f.repo,
        &allowed,
        &f.user_root,
        &open_req("feature/login", false),
    )
    .await
    .expect("reuse");
    assert!(again.reused);
    assert_eq!(again.worktree.id, opened.worktree.id);

    // 主工作区不能再检出被工作树占用的分支。
    let in_use = workflow::switch_branch(
        &f.repo,
        &allowed,
        &SwitchBranchRequest {
            branch: "feature/login".into(),
            create: false,
            track: None,
            dirty_strategy: DirtyStrategy::Carry,
        },
        Gate::open(),
    )
    .await
    .expect_err("branch in use");
    assert_eq!(in_use.code, codes::BRANCH_IN_USE);

    // 工作树目录进入窗口的允许边界，状态栏可以直接操作它。
    let roots = git_worktree::session_roots_within(&allowed);
    assert!(roots.iter().any(|r| r == &dir));

    let listed = list(&f.repo, &allowed, &f.user_root).await.expect("list");
    assert!(listed
        .worktrees
        .iter()
        .any(|w| w.id == opened.worktree.id && w.kind == GitWorktreeKind::UserBranch));

    let thread = "test-user-branch-thread-a";
    let bound = bind_thread(
        &f.repo,
        &allowed,
        &f.user_root,
        &opened.worktree.id,
        thread,
        Gate::open(),
    )
    .await
    .expect("bind");
    assert_eq!(bound.bound_threads, vec![thread.to_string()]);
    assert!(git_worktree::is_user_branch_thread(thread));
    assert_eq!(
        git_worktree::session(thread).unwrap().worktree_dir,
        git_worktree::user_branch(&opened.worktree.id)
            .unwrap()
            .overlay
            .worktree_dir
    );

    // 有对话在工作树里跑：关闭需要确认。
    let units = vec![RunningUnit {
        kind: ActivityKind::Conversation,
        thread_id: thread.into(),
        scope_id: None,
        exec_roots: vec![dir.clone()],
    }];
    let pending = Gate {
        units: &units,
        confirmed: false,
    };
    let active = close(
        &f.repo,
        &allowed,
        &f.user_root,
        &opened.worktree.id,
        pending,
    )
    .await
    .expect_err("needs confirmation");
    assert_eq!(active.code, codes::WORKSPACE_ACTIVE);

    // 删除对话只解绑，不提交。
    std::fs::write(dir.join("wip.txt"), "wip\n").unwrap();
    let discarded = git_worktree::discard_session(&f.user_root, thread, "")
        .await
        .expect("discard");
    assert!(discarded.is_none());
    assert!(git_worktree::session(thread).is_none());
    assert_eq!(git(&f.repo, &["rev-list", "--count", "feature/login"]), "1");

    // 有未提交改动：拒绝关闭。
    let dirty = close(
        &f.repo,
        &allowed,
        &f.user_root,
        &opened.worktree.id,
        Gate::open(),
    )
    .await
    .expect_err("dirty");
    assert_eq!(dirty.code, codes::WORKTREE_DIRTY);
    assert!(dir.is_dir());

    std::fs::remove_file(dir.join("wip.txt")).unwrap();
    close(
        &f.repo,
        &allowed,
        &f.user_root,
        &opened.worktree.id,
        Gate::open(),
    )
    .await
    .expect("close clean");
    assert!(!dir.exists());
    assert!(git_worktree::user_branch(&opened.worktree.id).is_none());
    assert_eq!(
        git(&f.repo, &["branch", "--list", "feature/login"]),
        "feature/login"
    );
}

#[tokio::test]
async fn new_branch_worktree_survives_rehydration_with_its_bindings() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let allowed = vec![f.repo.clone()];
    let opened = open_branch(&f.repo, &allowed, &f.user_root, &open_req("topic", true))
        .await
        .expect("open new branch");
    let thread = "test-user-branch-thread-b";
    bind_thread(
        &f.repo,
        &allowed,
        &f.user_root,
        &opened.worktree.id,
        thread,
        Gate::open(),
    )
    .await
    .expect("bind");

    // 模拟重启：清掉内存登记再从记录读回。
    git_worktree::set_session_for_test(thread, None);
    git_worktree::hydrate_sessions(&f.user_root);
    assert!(git_worktree::is_user_branch_thread(thread));

    // Fork 工作树的「结束」不能作用在分支工作树上。
    let finish = git_worktree::finish_session(&f.user_root, thread, "msg")
        .await
        .expect_err("user branch is not finished by fork flow");
    assert_eq!(finish.code, git_worktree::ERROR_UNAVAILABLE);

    let unbound = unbind_thread(&f.repo, &allowed, &f.user_root, thread, Gate::open())
        .await
        .expect("unbind");
    assert!(unbound);
    close(
        &f.repo,
        &allowed,
        &f.user_root,
        &opened.worktree.id,
        Gate::open(),
    )
    .await
    .expect("close");
    assert_eq!(git(&f.repo, &["branch", "--list", "topic"]), "topic");
}

#[tokio::test]
async fn foreign_worktree_ids_and_bad_names_are_rejected() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let other = fixture();
    let opened = open_branch(
        &other.repo,
        std::slice::from_ref(&other.repo),
        &other.user_root,
        &open_req("feature/login", false),
    )
    .await
    .expect("open other");
    let allowed = vec![f.repo.clone()];
    let foreign = close(
        &f.repo,
        &allowed,
        &f.user_root,
        &opened.worktree.id,
        Gate::open(),
    )
    .await
    .expect_err("foreign id");
    assert_eq!(foreign.code, crate::git_status::codes::PATH_NOT_ALLOWED);

    let bad = open_branch(&f.repo, &allowed, &f.user_root, &open_req("-x", true))
        .await
        .expect_err("bad name");
    assert_eq!(bad.code, codes::INVALID_REF);
    let missing = open_branch(&f.repo, &allowed, &f.user_root, &open_req("nope", false))
        .await
        .expect_err("missing");
    assert_eq!(missing.code, codes::INVALID_REF);

    close(
        &other.repo,
        std::slice::from_ref(&other.repo),
        &other.user_root,
        &opened.worktree.id,
        Gate::open(),
    )
    .await
    .expect("cleanup");
}
