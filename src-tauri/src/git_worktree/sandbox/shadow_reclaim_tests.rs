//! 影子仓库回收：快照失败时删掉 / prune 这次写入的对象；没人引用的影子仓库启动时只统计、手动清理才删。

use std::path::{Path, PathBuf};
use std::time::Duration;

use tempfile::tempdir;

use crate::security::path_norm::norm;
use crate::storage::db::subagent_sandbox::{self as store, SlotRow, STATE_FREE, STATE_HELD};

use super::gc_policy::SandboxGcPolicy;
use super::maintain::gc_at;
use super::shadow::{SHADOW_DIR, SNAPSHOT_REF};
use super::shadow_orphans::{clean, scan};
use super::shadow_reclaim::in_sandboxes_layout;
use super::tests::{git, git_available, overlay_dir};
use super::*;

const PROJECT_ROOT_KEY: &str = "stabledge.projectRoot";

pub(super) async fn non_git(dir: &Path) -> bool {
    super::super::ops::toplevel(dir).await.unwrap().is_none()
}

fn shadow_path(user_root: &Path, project: &Path) -> PathBuf {
    sandboxes_root(user_root)
        .join(repo_key(&norm(project)))
        .join(SHADOW_DIR)
}

/// 在 `git_dir` 建一个裸仓库，记下项目目录。
pub(super) fn bare_shadow(git_dir: &Path, project: &Path) {
    std::fs::create_dir_all(git_dir).unwrap();
    git(git_dir, &["init", "--bare", "--quiet", "."]);
    git(
        git_dir,
        &["config", PROJECT_ROOT_KEY, &project.to_string_lossy()],
    );
}

/// 往对象库里写一个没人引用的对象（模拟失败的 `git add` 留下的东西）。
pub(super) fn dangling_object(git_dir: &Path, content: &str) -> String {
    let file = git_dir.join("dangling.txt");
    std::fs::write(&file, content).unwrap();
    let oid = git(git_dir, &["hash-object", "-w", &file.to_string_lossy()]);
    std::fs::remove_file(file).unwrap();
    oid
}

fn object_exists(git_dir: &Path, oid: &str) -> bool {
    let mut command = std::process::Command::new("git");
    command.current_dir(git_dir).args(["cat-file", "-e", oid]);
    crate::process::no_window::apply_std(&mut command);
    command.status().map(|s| s.success()).unwrap_or(false)
}

/// 把 `info/` 换成同名文件：写排除规则时必然失败，快照在 `git add` 之前出错。
fn break_info_dir(git_dir: &Path) {
    let info = git_dir.join("info");
    std::fs::remove_dir_all(&info).unwrap();
    std::fs::write(info, "not a directory").unwrap();
}

fn restore_info_dir(git_dir: &Path) {
    let info = git_dir.join("info");
    std::fs::remove_file(&info).unwrap();
    std::fs::create_dir_all(info).unwrap();
}

#[tokio::test]
async fn failed_first_snapshot_removes_whole_shadow_repository() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), "1\n").unwrap();
    let git_dir = shadow_path(u, p);
    bare_shadow(&git_dir, p);
    dangling_object(&git_dir, "left over by a failed add\n");
    break_info_dir(&git_dir);

    branch_create(u, "t1", p, "a", None, false, None)
        .await
        .unwrap_err();
    assert!(
        !git_dir.exists(),
        "never-snapshotted shadow must be removed"
    );
    // 用户项目不受影响；修好之后照常能重新建。
    assert!(p.join("app.txt").is_file());
    let created = branch_create(u, "t1", p, "a", None, false, None)
        .await
        .unwrap();
    assert!(created.shadow.unwrap().first);
}

#[tokio::test]
async fn failed_snapshot_prunes_objects_but_keeps_snapshot_and_slots() {
    let (user_root, project) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(project.path()).await {
        return;
    }
    let (u, p) = (user_root.path(), project.path());
    std::fs::write(p.join("app.txt"), "1\n").unwrap();
    let a = branch_create(u, "t1", p, "a", None, false, None)
        .await
        .unwrap();
    let git_dir = shadow_path(u, p);
    let got = match acquire(u, "t1", p, Some("a"), None, Duration::ZERO)
        .await
        .unwrap()
    {
        AcquireOutcome::Acquired(acquired) => acquired,
        AcquireOutcome::Queued(queued) => panic!("unexpected queue: {queued:?}"),
    };
    let slot = overlay_dir(&got.scope_id);

    let oid = dangling_object(&git_dir, "unreachable\n");
    assert!(object_exists(&git_dir, &oid));
    break_info_dir(&git_dir);
    std::fs::write(p.join("app.txt"), "2\n").unwrap();
    branch_create(u, "t1", p, "b", None, false, None)
        .await
        .unwrap_err();

    assert!(!object_exists(&git_dir, &oid), "unreachable object pruned");
    assert_eq!(git(&git_dir, &["rev-parse", SNAPSHOT_REF]), a.base_commit);
    git(&slot, &["status", "--porcelain"]);
    git(&slot, &["cat-file", "-e", "HEAD^{tree}"]);
    release(u, &got.scope_id, true, "work").await.unwrap();

    restore_info_dir(&git_dir);
    let b = branch_create(u, "t1", p, "b", None, false, None)
        .await
        .unwrap();
    assert_ne!(b.base_commit, a.base_commit);
}

pub(super) fn slot_row(repo_key: &str, repo_root: &Path) -> SlotRow {
    SlotRow {
        repo_key: repo_key.to_string(),
        slot: 0,
        repo_root: repo_root.to_string_lossy().into_owned(),
        state: STATE_FREE.to_string(),
        thread_id: None,
        scope_id: None,
        branch: None,
        base: None,
        dep_state: String::new(),
        created_at_ms: 0,
        last_used_at_ms: 0,
    }
}

#[tokio::test]
async fn startup_only_counts_and_manual_clean_removes_unreferenced_shadows() {
    let (user_root, plain, repo) = (tempdir().unwrap(), tempdir().unwrap(), tempdir().unwrap());
    if !git_available() || !non_git(plain.path()).await {
        return;
    }
    git(repo.path(), &["init", "--quiet"]);
    let u = user_root.path();
    let root = sandboxes_root(u);
    let dir = |key: &str| root.join(key).join(SHADOW_DIR);
    let missing = plain.path().join("gone");

    bare_shadow(&dir("dead"), plain.path());
    dangling_object(&dir("dead"), "garbage\n");
    bare_shadow(&dir("missing"), &missing);
    bare_shadow(&dir("gitproject"), repo.path());
    bare_shadow(&dir("hasref"), plain.path());
    let oid = dangling_object(&dir("hasref"), "kept\n");
    git(&dir("hasref"), &["update-ref", SNAPSHOT_REF, &oid]);
    bare_shadow(&dir("linked"), plain.path());
    std::fs::create_dir_all(dir("linked").join("worktrees").join("0")).unwrap();
    bare_shadow(&dir("row"), plain.path());
    // 留待合并的槽位：启动时的 gc 不会把它当空闲槽位删掉。
    let mut held = slot_row("row", &dir("row"));
    held.state = STATE_HELD.to_string();
    with_db(u, |conn| store::upsert(conn, &held)).unwrap();
    // 槽位目录还在时只删 shadow.git，不动兄弟目录。
    std::fs::create_dir_all(root.join("dead").join("3")).unwrap();

    // 启动回收只统计：一个都不删，候选是 dead 与 missing。
    recover(u).await;
    for key in ["dead", "missing", "gitproject", "hasref", "linked", "row"] {
        assert!(dir(key).is_dir(), "{key} must survive startup");
    }
    let found = scan(u).await.unwrap();
    let mut keys: Vec<&str> = found.items.iter().map(|item| item.key.as_str()).collect();
    keys.sort_unstable();
    assert_eq!(keys, ["dead", "missing"]);
    assert_eq!(found.failed_count, 2);
    assert!(found.failed_bytes > 0 && found.gone_count == 0);

    // 手动清理才删。
    let cleaned = clean(u).await.unwrap();
    assert_eq!((cleaned.removed, cleaned.failed), (2, 0));
    assert_eq!(cleaned.freed_bytes, found.total_bytes());
    assert!(!dir("dead").exists() && root.join("dead").join("3").is_dir());
    assert!(!root.join("missing").exists());
    for kept in ["gitproject", "hasref", "linked", "row"] {
        assert!(dir(kept).is_dir(), "{kept} must be kept");
    }
    assert!(plain.path().is_dir() && repo.path().join(".git").is_dir());
    assert_eq!(clean(u).await.unwrap().removed, 0);
    assert!(scan(u).await.unwrap().items.is_empty());
}

/// 每日回收只清旧快照的对象，不动槽位工作树的登记：`worktrees/<n>` 不论有没有 `gitdir` 都要留着，
/// 否则无主判定（`has_linked_worktrees`）会变。
#[tokio::test]
async fn daily_gc_keeps_linked_worktree_entries() {
    let (user_root, plain) = (tempdir().unwrap(), tempdir().unwrap());
    if !git_available() {
        return;
    }
    let u = user_root.path();
    let git_dir = sandboxes_root(u).join("linked").join(SHADOW_DIR);
    bare_shadow(&git_dir, plain.path());
    let entries = git_dir.join("worktrees");
    std::fs::create_dir_all(entries.join("0")).unwrap();
    std::fs::create_dir_all(entries.join("1")).unwrap();
    let gone = plain.path().join("gone").join(".git");
    std::fs::write(
        entries.join("1").join("gitdir"),
        gone.to_string_lossy().as_bytes(),
    )
    .unwrap();

    gc_at(u, 0, &SandboxGcPolicy::default()).await.unwrap();
    assert!(
        entries.join("0").is_dir(),
        "empty worktree entry must survive gc"
    );
    assert!(
        entries.join("1").is_dir(),
        "stale worktree entry must survive gc"
    );
}

#[test]
fn layout_check_rejects_paths_outside_sandboxes() {
    let base = Path::new("C:/data/worktrees/sandboxes/abc");
    assert!(in_sandboxes_layout(&base.join(SHADOW_DIR)));
    assert!(!in_sandboxes_layout(&base.join("other.git")));
    assert!(!in_sandboxes_layout(Path::new(
        "C:/data/projects/sandboxes/abc/shadow.git"
    )));
    assert!(!in_sandboxes_layout(Path::new("C:/shadow.git")));
}
