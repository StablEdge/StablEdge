//! S1 快照链的并发窗口：老调用 `fresh_base` 的快照在落 ref 前不会被顶掉或回收；
//! 每日回收拿不到链锁就跳过；新建的影子仓库没有常驻分支 ref。

use std::path::Path;

use tempfile::tempdir;

use super::gc_policy::SandboxGcPolicy;
use super::maintain::gc_at;
use super::pool::{claim, inspect, Claim};
use super::prepare::{prepare, Target};
use super::shadow::{self, SNAPSHOT_REF};
use super::shadow_chain::{self, has_active_refs};
use super::shadow_gc::collect;
use super::tests::{git, git_available};
use super::*;

const TICKET: &str = "race-ticket";

async fn non_git(dir: &Path) -> bool {
    super::super::ops::toplevel(dir).await.unwrap().is_none()
}

fn exists(git_dir: &Path, rev: &str) -> bool {
    let mut command = std::process::Command::new("git");
    command.current_dir(git_dir).args(["cat-file", "-e", rev]);
    crate::process::no_window::apply_std(&mut command);
    command.status().map(|s| s.success()).unwrap_or(false)
}

#[tokio::test]
async fn fresh_base_branch_survives_root_snapshot_and_gc_before_claim() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), "first\n").unwrap();
    let origin = inspect(u, p, true).await.unwrap();
    let shadow_dir = origin.repo_root.clone();
    let warmed = origin.base.clone();
    assert!(!has_active_refs(&shadow_dir).await);

    // inspect 与 claim 之间：别的快照拍出新的根提交顶掉它，每日回收再把它删掉。
    std::fs::write(p.join("app.txt"), "second\n").unwrap();
    let located = shadow::locate(u, p).await.unwrap().unwrap();
    let other = shadow::snapshot(&located, None).await.unwrap().commit;
    assert_ne!(other, warmed);
    gc_at(u, now_ms(), &SandboxGcPolicy::default())
        .await
        .unwrap();
    assert!(!exists(&shadow_dir, &warmed), "warm-up snapshot collected");

    let target = Target::Fresh;
    let claimed = match claim(u, &origin, "t1", &target, TICKET).await.unwrap() {
        Claim::Slot(claimed) => claimed,
        Claim::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    };
    let acquired = prepare(u, &origin, "t1", &target, claimed).await.unwrap();
    assert_eq!(
        acquired.base,
        git(&shadow_dir, &["rev-parse", SNAPSHOT_REF])
    );
    assert_eq!(
        git(&shadow_dir, &["rev-parse", &acquired.branch]),
        acquired.base
    );
    assert!(has_active_refs(&shadow_dir).await);
    let slot = slot_dir(u, &origin.repo_key, acquired.slot);
    let read = std::fs::read_to_string(slot.join("app.txt")).unwrap();
    assert_eq!(read.replace("\r\n", "\n"), "second\n");
    release(u, &acquired.scope_id, false, "done").await.unwrap();
}

#[tokio::test]
async fn gc_skips_repo_whose_chain_lock_is_held() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), "first\n").unwrap();
    let located = shadow::locate(u, p).await.unwrap().unwrap();
    shadow::snapshot(&located, None).await.unwrap();

    let held = shadow_chain::lock(&located.key).lock_owned().await;
    // 别的项目的链锁不受影响。
    assert!(shadow_chain::lock("another-repo").try_lock_owned().is_ok());
    let done = collect(u, None).await;
    assert_eq!((done.collected, done.skipped_locked), (0, 1));
    drop(held);
    let done = collect(u, None).await;
    assert_eq!((done.collected, done.skipped_locked), (1, 0));
}

#[tokio::test]
async fn new_shadow_repo_has_no_resident_branch_ref() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), "first\n").unwrap();
    let located = shadow::locate(u, p).await.unwrap().unwrap();
    let first = shadow::snapshot(&located, None).await.unwrap();
    assert!(first.first);
    // `init --bare` 的 HEAD 指向还没诞生的默认分支，refs/heads/ 下什么都没有。
    let refs = git(&located.git_dir, &["for-each-ref", "refs/heads/"]);
    assert!(refs.is_empty(), "{refs}");
    assert!(!has_active_refs(&located.git_dir).await);
}
