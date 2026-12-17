//! S1 快照链：有分支时接链（合并能成功），没分支时拍根提交，分支删光后每日回收清掉旧链。

use std::path::{Path, PathBuf};
use std::time::Duration;

use tempfile::tempdir;

use super::gc_policy::SandboxGcPolicy;
use super::maintain::gc_at;
use super::shadow::{SHADOW_DIR, SNAPSHOT_REF};
use super::shadow_chain::has_active_refs;
use super::shadow_gc::collect;
use super::tests::{git, git_available, overlay_dir};
use super::*;

const ORIGINAL: &str = "1\n2\n3\n";

pub(super) async fn non_git(dir: &Path) -> bool {
    super::super::ops::toplevel(dir).await.unwrap().is_none()
}

pub(super) fn shadow_dir(user_root: &Path, project: &Path) -> PathBuf {
    sandboxes_root(user_root)
        .join(repo_key(&crate::security::path_norm::norm(project)))
        .join(SHADOW_DIR)
}

pub(super) fn exists(git_dir: &Path, rev: &str) -> bool {
    let mut command = std::process::Command::new("git");
    command.current_dir(git_dir).args(["cat-file", "-e", rev]);
    crate::process::no_window::apply_std(&mut command);
    command.status().map(|s| s.success()).unwrap_or(false)
}

fn parent(git_dir: &Path, rev: &str) -> Option<String> {
    let line = git(git_dir, &["rev-list", "--parents", "-n", "1", rev]);
    line.split_whitespace().nth(1).map(str::to_string)
}

pub(super) async fn create(u: &Path, p: &Path, name: &str) -> String {
    branch_create(u, "t1", p, name, None, false, None)
        .await
        .unwrap()
        .base_commit
}

pub(super) async fn remove(u: &Path, name: &str) {
    branch_delete(u, "t1", name, None).await.unwrap();
}

#[tokio::test]
async fn active_branch_chains_snapshots_and_apply_merges_user_edits() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), ORIGINAL).unwrap();
    std::fs::write(p.join("notes.txt"), "user\n").unwrap();
    let base = create(u, p, "a").await;
    let shadow = shadow_dir(u, p);
    assert!(has_active_refs(&shadow).await);
    let got = match acquire(u, "t1", p, Some("a"), None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    };
    std::fs::write(
        overlay_dir(&got.scope_id).join("app.txt"),
        "1 from a\n2\n3\n",
    )
    .unwrap();
    release(u, &got.scope_id, true, "work").await.unwrap();
    // 子代理干活期间用户改了别的文件：应用前的快照必须接在 base 后面，才能合进集成分支。
    std::fs::write(p.join("notes.txt"), "user edited\n").unwrap();
    let merged = branch_merge(u, "t1", Some(p), "a", "").await.unwrap();
    assert!(
        matches!(merged, BranchMergeOutcome::Merged { .. }),
        "{merged:?}"
    );
    let applied = apply(u, "t1", ApplyOptions::default()).await.unwrap();
    assert!(
        matches!(applied, ApplyOutcome::Applied { .. }),
        "{applied:?}"
    );
    let latest = git(&shadow, &["rev-parse", SNAPSHOT_REF]);
    assert_ne!(latest, base);
    assert_eq!(parent(&shadow, &latest), Some(base));
    let read = |file: &str| {
        std::fs::read_to_string(p.join(file))
            .unwrap()
            .replace("\r\n", "\n")
    };
    assert_eq!(read("app.txt"), "1 from a\n2\n3\n");
    assert_eq!(read("notes.txt"), "user edited\n");
}

#[tokio::test]
async fn snapshot_without_branches_is_a_root_commit() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), ORIGINAL).unwrap();
    let first = create(u, p, "a").await;
    let shadow = shadow_dir(u, p);
    std::fs::write(p.join("app.txt"), "edited\n").unwrap();
    let chained = create(u, p, "b").await;
    assert_eq!(parent(&shadow, &chained), Some(first));
    remove(u, "a").await;
    remove(u, "b").await;
    assert!(!has_active_refs(&shadow).await);

    // 内容没变，但上一次快照还挂着历史：换成同一棵树的根提交，旧链才能被回收。
    let unchanged = create(u, p, "c").await;
    assert_ne!(unchanged, chained);
    assert_eq!(parent(&shadow, &unchanged), None);
    let tree = |rev: &str| git(&shadow, &["rev-parse", &format!("{rev}^{{tree}}")]);
    assert_eq!(tree(&unchanged), tree(&chained));
    remove(u, "c").await;
    // 已经是根提交、内容也没变：沿用。
    assert_eq!(create(u, p, "d").await, unchanged);
    remove(u, "d").await;
    std::fs::write(p.join("app.txt"), "again\n").unwrap();
    let root = create(u, p, "e").await;
    assert_eq!(parent(&shadow, &root), None);
}

#[tokio::test]
async fn gc_after_branches_deleted_drops_old_chain() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), ORIGINAL).unwrap();
    let old = create(u, p, "a").await;
    let shadow = shadow_dir(u, p);
    std::fs::write(p.join("app.txt"), "second\n").unwrap();
    let old_tip = create(u, p, "b").await;
    let old_blob = git(&shadow, &["rev-parse", &format!("{old}:app.txt")]);
    remove(u, "a").await;
    remove(u, "b").await;
    std::fs::write(p.join("app.txt"), "third\n").unwrap();
    let fresh = create(u, p, "c").await;
    assert_eq!(parent(&shadow, &fresh), None);

    gc_at(u, now_ms(), &SandboxGcPolicy::default())
        .await
        .unwrap();
    for rev in [&old, &old_tip, &old_blob] {
        assert!(!exists(&shadow, rev), "{rev} must be collected");
    }
    assert!(exists(&shadow, &fresh));
    assert_eq!(git(&shadow, &["rev-parse", SNAPSHOT_REF]), fresh);
}

#[tokio::test]
async fn gc_with_active_branch_keeps_branch_and_chain() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), ORIGINAL).unwrap();
    let base = create(u, p, "a").await;
    let shadow = shadow_dir(u, p);
    std::fs::write(p.join("app.txt"), "second\n").unwrap();
    let tip = create(u, p, "b").await;
    remove(u, "b").await;

    let done = collect(u, None).await;
    assert_eq!(
        (done.collected, done.skipped_busy, done.over_warn),
        (1, 0, 0)
    );
    let branch = super::branches::full_name("t1", "a");
    assert_eq!(git(&shadow, &["rev-parse", &branch]), base);
    assert!(exists(&shadow, &base) && exists(&shadow, &tip));
    assert_eq!(parent(&shadow, &tip), Some(base.clone()));
    // 超过提醒阈值只记警告，不删分支。
    assert_eq!(collect(u, Some(0)).await.over_warn, 1);
    assert_eq!(git(&shadow, &["rev-parse", &branch]), base);
}
