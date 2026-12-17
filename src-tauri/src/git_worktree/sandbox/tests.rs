use std::path::Path;
use std::time::Duration;

use tempfile::tempdir;

use super::gc_policy::SandboxGcPolicy;
use super::maintain::{enforce_cap, gc_at};
use super::pool::SandboxAcquired;
use super::*;
use crate::storage::db::subagent_sandbox::{self as store, STATE_BUSY, STATE_FREE, STATE_HELD};

pub(super) fn git_available() -> bool {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("--version");
    crate::process::no_window::apply_std(&mut cmd);
    cmd.output().map(|o| o.status.success()).unwrap_or(false)
}

pub(super) fn git(root: &Path, args: &[&str]) -> String {
    let mut command = std::process::Command::new("git");
    command.current_dir(root).args(args);
    crate::process::no_window::apply_std(&mut command);
    let out = command.output().expect("run git");
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

pub(super) fn init_repo(root: &Path) {
    git(root, &["init", "-q"]);
    git(root, &["config", "user.name", "Owner"]);
    git(root, &["config", "user.email", "owner@example.invalid"]);
    std::fs::write(root.join("app.txt"), "base\n").unwrap();
    std::fs::write(root.join(".gitignore"), "deps/\n").unwrap();
    std::fs::write(root.join("package.json"), "{}\n").unwrap();
    git(root, &["add", "."]);
    git(root, &["commit", "-q", "-m", "base"]);
}

async fn take(user_root: &Path, thread: &str, repo: &Path) -> SandboxAcquired {
    match acquire(user_root, thread, repo, None, None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    }
}

fn rows(user_root: &Path) -> Vec<store::SlotRow> {
    let conn = crate::storage::db::open_user_db(user_root).unwrap();
    store::list_all(&conn).unwrap()
}

pub(super) fn overlay_dir(scope_id: &str) -> std::path::PathBuf {
    super::super::subagent_overlay(scope_id)
        .unwrap()
        .worktree_dir
        .clone()
}

#[tokio::test]
async fn released_slot_keeps_ignored_files_and_is_reused() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());

    let first = take(user_root.path(), "thread-a", repo.path()).await;
    assert!(first.fresh);
    let dir = overlay_dir(&first.scope_id);
    std::fs::write(dir.join("app.txt"), "changed\n").unwrap();
    std::fs::create_dir_all(dir.join("deps")).unwrap();
    std::fs::write(dir.join("deps").join("cache.bin"), "warm").unwrap();
    let released = release(user_root.path(), &first.scope_id, false, "work")
        .await
        .unwrap();
    assert!(released.finished.changed);
    assert_eq!(released.finished.commits, 1);
    assert!(!owns(&first.scope_id));
    assert!(super::super::subagent_overlay(&first.scope_id).is_none());
    assert_eq!(rows(user_root.path())[0].state, STATE_FREE);
    // 分支已不被槽位检出，主工作区能直接合并它。
    git(
        repo.path(),
        &["merge", "--no-edit", "-q", &released.finished.branch],
    );
    // Windows 上 core.autocrlf 可能把换行检出成 CRLF。
    let merged = std::fs::read_to_string(repo.path().join("app.txt")).unwrap();
    assert_eq!(merged.trim_end(), "changed");

    // 依赖清单变了：复用槽位时提醒重装。
    std::fs::write(repo.path().join("package.json"), "{\"a\":1}\n").unwrap();
    git(repo.path(), &["commit", "-q", "-am", "deps"]);
    let second = take(user_root.path(), "thread-b", repo.path()).await;
    assert!(!second.fresh);
    assert_eq!(second.slot, first.slot);
    assert_eq!(second.deps_changed, ["package.json"]);
    let dir = overlay_dir(&second.scope_id);
    assert!(dir.join("deps").join("cache.bin").is_file());
    let none = release(user_root.path(), &second.scope_id, false, "")
        .await
        .unwrap();
    assert!(!none.finished.changed);
    assert!(git(repo.path(), &["branch", "--list", &none.finished.branch]).is_empty());
}

#[tokio::test]
async fn full_pool_queues_in_order_until_a_slot_frees() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let mut taken = Vec::new();
    for _ in 0..POOL_SIZE {
        taken.push(take(user_root.path(), "thread-a", repo.path()).await);
    }
    let AcquireOutcome::Queued(first) = acquire(
        user_root.path(),
        "thread-b",
        repo.path(),
        None,
        None,
        Duration::ZERO,
    )
    .await
    .unwrap() else {
        panic!("pool should be full");
    };
    assert_eq!((first.position, first.busy), (1, POOL_SIZE as usize));
    let AcquireOutcome::Queued(second) = acquire(
        user_root.path(),
        "thread-c",
        repo.path(),
        None,
        None,
        Duration::ZERO,
    )
    .await
    .unwrap() else {
        panic!("pool should be full");
    };
    assert_eq!(second.position, 2);

    release(user_root.path(), &taken[0].scope_id, false, "")
        .await
        .unwrap();
    // 第二位不能插队。
    let still = acquire(
        user_root.path(),
        "thread-c",
        repo.path(),
        None,
        Some(second.ticket.clone()),
        Duration::ZERO,
    )
    .await
    .unwrap();
    assert!(matches!(still, AcquireOutcome::Queued(ref q) if q.position == 2));
    let got = acquire(
        user_root.path(),
        "thread-b",
        repo.path(),
        None,
        Some(first.ticket.clone()),
        Duration::from_secs(1),
    )
    .await
    .unwrap();
    let AcquireOutcome::Acquired(got) = got else {
        panic!("first in line should get the slot");
    };
    assert!(!got.fresh);
    dequeue(&second.ticket);
    for acquired in taken.iter().skip(1).chain(std::iter::once(&got)) {
        release(user_root.path(), &acquired.scope_id, false, "")
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn kept_slot_is_held_and_not_handed_out() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let held = take(user_root.path(), "thread-a", repo.path()).await;
    std::fs::write(overlay_dir(&held.scope_id).join("new.txt"), "x").unwrap();
    let committed = commit(&held.scope_id, "step").await.unwrap();
    assert_eq!(committed.commits, 1);
    let done = release(user_root.path(), &held.scope_id, true, "")
        .await
        .unwrap();
    assert!(done.held);
    assert_eq!(rows(user_root.path())[0].state, STATE_HELD);
    let next = take(user_root.path(), "thread-b", repo.path()).await;
    assert_ne!(next.slot, held.slot);
    release(user_root.path(), &next.scope_id, false, "")
        .await
        .unwrap();
}

#[tokio::test]
async fn recovery_commits_abandoned_slots_and_gc_reclaims_idle_ones() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let lost = take(user_root.path(), "thread-a", repo.path()).await;
    let dir = overlay_dir(&lost.scope_id);
    std::fs::write(dir.join("app.txt"), "unsaved\n").unwrap();
    // 模拟进程退出：内存里的登记全没了，库里还是 busy。
    set_live(&lost.scope_id, false);
    super::super::registry()
        .lock()
        .unwrap()
        .remove(&lost.scope_id);

    recover(user_root.path()).await;
    let row = &rows(user_root.path())[0];
    assert_eq!(row.state, STATE_FREE);
    let log = git(repo.path(), &["log", "--format=%s", &lost.branch]);
    assert!(log.starts_with(RECOVERED_MESSAGE), "{log}");
    assert!(dir.is_dir());

    let policy = SandboxGcPolicy::default();
    let not_yet = row.last_used_at_ms;
    assert_eq!(
        gc_at(user_root.path(), not_yet, &policy)
            .await
            .unwrap()
            .removed,
        0
    );
    // 回收天数按设置：改成 1 天后两天没用就回收。
    let short = SandboxGcPolicy {
        idle_days: 1,
        ..SandboxGcPolicy::default()
    };
    let later = row.last_used_at_ms + 2 * super::gc_policy::MS_PER_DAY;
    assert_eq!(
        gc_at(user_root.path(), later, &short)
            .await
            .unwrap()
            .removed,
        1
    );
    assert!(rows(user_root.path()).is_empty());
    assert!(!dir.exists());
}

#[tokio::test]
async fn disk_cap_removes_free_slots_but_not_busy_ones() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let busy = take(user_root.path(), "thread-a", repo.path()).await;
    let idle = take(user_root.path(), "thread-b", repo.path()).await;
    release(user_root.path(), &idle.scope_id, false, "")
        .await
        .unwrap();
    let removed = {
        let _guard = pool_lock().lock().await;
        enforce_cap(user_root.path(), 0).await.unwrap()
    };
    assert_eq!(removed, 1);
    let left = rows(user_root.path());
    assert_eq!(left.len(), 1);
    assert_eq!(left[0].slot, busy.slot);
    assert_eq!(left[0].state, STATE_BUSY);
    release(user_root.path(), &busy.scope_id, false, "")
        .await
        .unwrap();
}

#[tokio::test]
async fn full_pool_reclaims_a_slot_whose_release_failed() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let mut taken = Vec::new();
    for _ in 0..POOL_SIZE {
        taken.push(take(user_root.path(), "thread-a", repo.path()).await);
    }
    // 模拟归还时 git 失败：作用域已注销、不再算在用，库里仍是 busy。
    let orphan = &taken[0];
    std::fs::write(overlay_dir(&orphan.scope_id).join("app.txt"), "late\n").unwrap();
    set_live(&orphan.scope_id, false);
    super::super::registry()
        .lock()
        .unwrap()
        .remove(&orphan.scope_id);

    let next = take(user_root.path(), "thread-b", repo.path()).await;
    assert_eq!(next.slot, orphan.slot);
    let log = git(repo.path(), &["log", "--format=%s", &orphan.branch]);
    assert!(log.starts_with(RECOVERED_MESSAGE), "{log}");
    for acquired in taken.iter().skip(1).chain(std::iter::once(&next)) {
        release(user_root.path(), &acquired.scope_id, false, "")
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn busy_rows_of_this_process_survive_recovery() {
    if !git_available() {
        return;
    }
    let (user_root, repo) = (tempdir().unwrap(), tempdir().unwrap());
    init_repo(repo.path());
    let live = take(user_root.path(), "thread-a", repo.path()).await;
    recover(user_root.path()).await;
    assert_eq!(rows(user_root.path())[0].state, STATE_BUSY);
    release(user_root.path(), &live.scope_id, false, "")
        .await
        .unwrap();
}

#[test]
fn dependency_changes_cover_added_removed_and_edited_files() {
    let before = "100644 blob aaa\tpackage.json\n100644 blob bbb\tCargo.lock";
    let after = "100644 blob ccc\tpackage.json\n100644 blob ddd\tuv.lock";
    assert_eq!(
        git::changed_dependencies(before, after),
        ["Cargo.lock", "package.json", "uv.lock"]
    );
    assert!(git::changed_dependencies(before, before).is_empty());
}
