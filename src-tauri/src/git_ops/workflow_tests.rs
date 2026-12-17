//! 分支与同步的真实仓库测试：远端用本地 bare 仓库模拟。

use std::path::{Path, PathBuf};

use tempfile::TempDir;

use super::*;
use crate::git_ops::codes;
use crate::git_ops::switch::DirtyStrategy;
use crate::git_ops::sync::PullOutcome;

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
    _dir: TempDir,
    /// 「别人」的克隆：负责往远端推新提交。
    other: PathBuf,
    /// 被测仓库。
    mine: PathBuf,
}

fn identity(root: &Path, name: &str) {
    git(root, &["config", "user.name", name]);
    git(
        root,
        &["config", "user.email", &format!("{name}@example.invalid")],
    );
}

/// 本机全局 core.autocrlf=true 时检出 / stash 恢复会把 LF 改成 CRLF；必须在 clone 时就关掉，
/// 事后再设会让已检出的文件显得被修改。
fn clone(parent: &Path, url: &str, name: &str) {
    git(parent, &["clone", "-c", "core.autocrlf=false", url, name]);
}

fn commit(root: &Path, file: &str, content: &str, message: &str) {
    std::fs::write(root.join(file), content).unwrap();
    git(root, &["add", "--", file]);
    git(root, &["commit", "-m", message]);
}

fn fixture() -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let bare = dir.path().join("remote.git");
    std::fs::create_dir(&bare).unwrap();
    git(&bare, &["init", "--bare"]);
    git(&bare, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    let bare_url = bare.to_string_lossy().to_string();

    let other = dir.path().join("other");
    clone(dir.path(), &bare_url, "other");
    identity(&other, "other");
    git(&other, &["checkout", "-b", "main"]);
    commit(&other, "app.txt", "base\n", "base");
    git(&other, &["push", "-u", "origin", "main"]);

    let mine = dir.path().join("mine");
    clone(dir.path(), &bare_url, "mine");
    identity(&mine, "mine");
    Fixture {
        _dir: dir,
        other,
        mine,
    }
}

async fn switch_open(
    root: &Path,
    allowed: &[PathBuf],
    request: &SwitchBranchRequest,
) -> Result<SwitchBranchResponse, GitStatusError> {
    switch_branch(root, allowed, request, Gate::open()).await
}

async fn restore_open(
    root: &Path,
    allowed: &[PathBuf],
    commit: &str,
) -> Result<StashRestoreResponse, GitStatusError> {
    restore_stash(root, allowed, commit, Gate::open()).await
}

async fn pull_open(
    root: &Path,
    allowed: &[PathBuf],
    mode: PullMode,
) -> Result<GitPullResponse, GitStatusError> {
    pull(root, allowed, mode, Gate::open()).await
}

#[tokio::test]
async fn running_conversation_in_the_repo_requires_confirmation() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let allowed = vec![f.mine.clone()];
    let units = vec![RunningUnit {
        kind: activity::ActivityKind::Conversation,
        thread_id: "t1".into(),
        scope_id: None,
        exec_roots: vec![f.mine.clone()],
    }];
    let pending = Gate {
        units: &units,
        confirmed: false,
    };
    let req = request("feature", true, DirtyStrategy::Carry);
    let err = switch_branch(&f.mine, &allowed, &req, pending)
        .await
        .expect_err("must ask first");
    assert_eq!(err.code, codes::WORKSPACE_ACTIVE);
    let err = pull(&f.mine, &allowed, PullMode::FfOnly, pending)
        .await
        .expect_err("pull must ask first");
    assert_eq!(err.code, codes::WORKSPACE_ACTIVE);
    assert_eq!(git(&f.mine, &["branch", "--show-current"]), "main");

    let listed = workspace_activity(&f.mine, &allowed, &units).expect("activity");
    assert_eq!(listed.items.len(), 1);

    let confirmed = Gate {
        units: &units,
        confirmed: true,
    };
    switch_branch(&f.mine, &allowed, &req, confirmed)
        .await
        .expect("confirmed switch");
    assert_eq!(git(&f.mine, &["branch", "--show-current"]), "feature");
}

fn request(branch: &str, create: bool, strategy: DirtyStrategy) -> SwitchBranchRequest {
    SwitchBranchRequest {
        branch: branch.to_string(),
        create,
        track: None,
        dirty_strategy: strategy,
    }
}

#[tokio::test]
async fn create_switch_and_reject_invalid_names() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let allowed = vec![f.mine.clone()];
    let created = switch_open(
        &f.mine,
        &allowed,
        &request("feature/login", true, DirtyStrategy::Carry),
    )
    .await
    .expect("create");
    assert_eq!(created.branch, "feature/login");
    let listed = list_branches(&f.mine, &allowed).await.expect("list");
    assert_eq!(listed.current.as_deref(), Some("feature/login"));
    assert!(listed.local.iter().any(|b| b.name == "main"));

    for bad in ["-x", "a..b", "bad name", ""] {
        let err = switch_open(&f.mine, &allowed, &request(bad, true, DirtyStrategy::Carry))
            .await
            .expect_err("invalid name");
        assert_eq!(err.code, codes::INVALID_REF, "{bad}");
    }
    let missing = switch_open(
        &f.mine,
        &allowed,
        &request("nope", false, DirtyStrategy::Carry),
    )
    .await
    .expect_err("missing branch");
    assert_eq!(missing.code, codes::INVALID_REF);
}

#[tokio::test]
async fn carry_conflict_is_blocked_and_stash_roundtrip_restores() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let allowed = vec![f.mine.clone()];
    switch_open(
        &f.mine,
        &allowed,
        &request("feature", true, DirtyStrategy::Carry),
    )
    .await
    .unwrap();
    commit(&f.mine, "app.txt", "feature\n", "feature change");
    std::fs::write(f.mine.join("app.txt"), "dirty\n").unwrap();
    std::fs::write(f.mine.join("notes.txt"), "untracked\n").unwrap();

    let blocked = switch_open(
        &f.mine,
        &allowed,
        &request("main", false, DirtyStrategy::Carry),
    )
    .await
    .expect_err("carry must be blocked");
    assert_eq!(blocked.code, codes::SWITCH_BLOCKED);

    let moved = switch_open(
        &f.mine,
        &allowed,
        &request("main", false, DirtyStrategy::Stash),
    )
    .await
    .expect("stash switch");
    assert!(moved.stashed);
    assert!(moved.restorable_stash.is_none());
    assert!(!f.mine.join("notes.txt").exists());

    let back = switch_open(
        &f.mine,
        &allowed,
        &request("feature", false, DirtyStrategy::Carry),
    )
    .await
    .expect("back");
    let entry = back
        .restorable_stash
        .expect("stash offered on original branch");
    let restored = restore_open(&f.mine, &allowed, &entry.commit)
        .await
        .expect("restore");
    assert!(restored.restored);
    assert_eq!(
        std::fs::read_to_string(f.mine.join("app.txt")).unwrap(),
        "dirty\n"
    );
    assert!(f.mine.join("notes.txt").exists());
    assert!(git(&f.mine, &["stash", "list"]).is_empty());
}

#[tokio::test]
async fn fetch_reports_behind_and_ff_pull_updates() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let allowed = vec![f.mine.clone()];
    commit(&f.other, "app.txt", "second\n", "second");
    git(&f.other, &["push"]);

    let fetched = fetch(&f.mine, &allowed, None).await.expect("fetch");
    assert_eq!(fetched.tracking.upstream.as_deref(), Some("origin/main"));
    assert_eq!(fetched.tracking.behind, 1);

    let pulled = pull_open(&f.mine, &allowed, PullMode::FfOnly)
        .await
        .expect("pull");
    assert_eq!(pulled.outcome, PullOutcome::Updated);
    assert_eq!(pulled.tracking.behind, 0);
    let again = pull_open(&f.mine, &allowed, PullMode::FfOnly)
        .await
        .expect("pull again");
    assert_eq!(again.outcome, PullOutcome::UpToDate);

    let bad_remote = fetch(&f.mine, &allowed, Some("--upload-pack=evil"))
        .await
        .expect_err("unknown remote");
    assert_eq!(bad_remote.code, codes::INVALID_REF);
}

#[tokio::test]
async fn diverged_pull_requires_merge_and_reports_conflicts() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let allowed = vec![f.mine.clone()];
    commit(&f.other, "app.txt", "theirs\n", "theirs");
    git(&f.other, &["push"]);
    commit(&f.mine, "app.txt", "ours\n", "ours");

    let not_ff = pull_open(&f.mine, &allowed, PullMode::FfOnly)
        .await
        .expect_err("diverged");
    assert_eq!(not_ff.code, codes::PULL_NOT_FF);

    let merged = pull_open(&f.mine, &allowed, PullMode::Merge)
        .await
        .expect("merge pull");
    assert_eq!(merged.outcome, PullOutcome::Conflict);
    assert!(merged
        .conflicts
        .iter()
        .any(|p| p.replace('\\', "/").ends_with("app.txt")));
}

#[tokio::test]
async fn remote_branch_can_be_tracked_and_status_reports_remotes() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let allowed = vec![f.mine.clone()];
    git(&f.other, &["checkout", "-b", "release"]);
    commit(&f.other, "release.txt", "r\n", "release");
    git(&f.other, &["push", "-u", "origin", "release"]);
    fetch(&f.mine, &allowed, None).await.expect("fetch");

    let listed = list_branches(&f.mine, &allowed).await.expect("list");
    let remote = listed
        .remote
        .iter()
        .find(|b| b.branch == "release")
        .expect("remote release listed");
    let tracked = switch_open(
        &f.mine,
        &allowed,
        &SwitchBranchRequest {
            branch: remote.branch.clone(),
            create: true,
            track: Some(remote.name.clone()),
            dirty_strategy: DirtyStrategy::Carry,
        },
    )
    .await
    .expect("track remote");
    assert_eq!(tracked.branch, "release");

    commit(&f.mine, "mine.txt", "m\n", "local");
    let status = crate::git_status::load_git_status(&f.mine, &allowed)
        .await
        .expect("status");
    assert_eq!(status.tracking.upstream.as_deref(), Some("origin/release"));
    assert_eq!(status.tracking.ahead, 1);
    assert_eq!(status.remotes.len(), 1);
    assert_eq!(
        status.remotes[0].provider,
        crate::git_status::forge::GitProvider::Local
    );
}

#[tokio::test]
async fn concurrent_write_on_same_repo_is_busy() {
    if !git_available() {
        return;
    }
    let f = fixture();
    let _held = super::repo_lock::acquire(&f.mine, "test").unwrap();
    let err = pull_open(&f.mine, std::slice::from_ref(&f.mine), PullMode::FfOnly)
        .await
        .expect_err("busy");
    assert_eq!(err.code, codes::BUSY);
}
