use std::path::PathBuf;

use rusqlite::params;
use tempfile::{tempdir, TempDir};

use super::*;
use crate::edit_cache::{
    cache_dir_for, find_pending_in_project, list_changes, record_write_churn_async,
    snapshot_before_write,
};

const PARENT: &str = "parent-thread";
const SCOPE: &str = "worktree-abc123";
const PROJECT: &str = "ws-a";
const OTHER_PROJECT: &str = "ws-b";

struct Fixture {
    user: TempDir,
    work: TempDir,
    worktree: TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self {
            user: tempdir().expect("user root"),
            work: tempdir().expect("work"),
            worktree: tempdir().expect("worktree"),
        }
    }

    fn root(&self) -> &Path {
        self.user.path()
    }

    fn thread(&self, id: &str, workspace: Option<&str>) {
        insert_thread(self.root(), id, workspace);
    }

    fn outside(&self, name: &str, content: &str) -> PathBuf {
        let path = self.work.path().join(name);
        std::fs::write(&path, content).expect("seed");
        path
    }

    fn inside(&self, name: &str, content: &str) -> PathBuf {
        let path = self.worktree.path().join(name);
        std::fs::write(&path, content).expect("seed");
        path
    }

    fn write(&self, thread: &str, path: &Path, content: &str) {
        snapshot_before_write(self.root(), thread, path).expect("snapshot");
        std::fs::write(path, content).expect("write");
    }

    fn hand_over(&self, worktree_dir: &Path) -> ScopeHandover {
        hand_over_scope(self.root(), SCOPE, PARENT, worktree_dir)
    }

    fn scope_dir_exists(&self) -> bool {
        thread_dir(self.root(), SCOPE).exists()
    }
}

fn insert_thread(user_root: &Path, id: &str, workspace: Option<&str>) {
    let conn = open_user_db(user_root).expect("db");
    conn.execute(
        "INSERT INTO thread (id, title, meta_json, updated_at, workspace_uuid) \
         VALUES (?1, 'T', '{}', '1', ?2)",
        params![id, workspace],
    )
    .expect("insert thread");
}

fn paths(user_root: &Path, thread: &str) -> Vec<String> {
    list_changes(user_root, thread)
        .into_iter()
        .map(|c| c.path)
        .collect()
}

#[tokio::test]
async fn outside_worktree_change_moves_to_parent_with_churn() {
    let fx = Fixture::new();
    fx.thread(PARENT, Some(PROJECT));
    let file = fx.outside("a.txt", "base\n");
    fx.write(SCOPE, &file, "sub\n");
    record_write_churn_async(
        fx.root(),
        SCOPE,
        &file,
        b"base\n".to_vec(),
        b"sub\n".to_vec(),
    )
    .await
    .expect("churn");

    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!(handed.moved, 1);
    assert!(!fx.scope_dir_exists(), "scope cache is purged");

    let changes = list_changes(fx.root(), PARENT);
    assert_eq!(changes.len(), 1);
    assert_eq!((changes[0].added, changes[0].removed), (1, 1));
    assert_eq!((changes[0].churn_added, changes[0].churn_removed), (1, 1));
    // 父对话目录名就是父对话自己写这个文件时会用的路径哈希。
    assert!(cache_dir_for(fx.root(), PARENT, &file)
        .join(BASELINE_FILE)
        .exists());

    // E1：编辑器跨对话查找能找到，归属父对话本身而不是作用域。
    let found =
        find_pending_in_project(fx.root(), Some(PROJECT), &file.to_string_lossy(), |_| None)
            .expect("find");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].thread_id, PARENT);
    assert_eq!(found[0].parent_thread_id, None);
}

#[test]
fn created_file_moves_as_created() {
    let fx = Fixture::new();
    fx.thread(PARENT, None);
    let file = fx.work.path().join("new.txt");
    fx.write(SCOPE, &file, "fresh\n");

    assert_eq!(fx.hand_over(fx.worktree.path()).moved, 1);
    let changes = list_changes(fx.root(), PARENT);
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].added, 1);
    assert!(cache_dir_for(fx.root(), PARENT, &file)
        .join(CREATED_MARKER)
        .exists());
}

#[test]
fn parent_baseline_wins_over_scope_baseline() {
    let fx = Fixture::new();
    fx.thread(PARENT, Some(PROJECT));
    let file = fx.outside("a.txt", "original\n");
    fx.write(PARENT, &file, "by-parent\n");
    fx.write(SCOPE, &file, "by-sub\n");

    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!((handed.moved, handed.kept_parent), (0, 1));
    let baseline = cache_dir_for(fx.root(), PARENT, &file).join(BASELINE_FILE);
    assert_eq!(std::fs::read(baseline).unwrap(), b"original\n");
    assert_eq!(paths(fx.root(), PARENT).len(), 1);
    assert!(!fx.scope_dir_exists());
}

#[test]
fn inside_worktree_change_never_reaches_parent() {
    let fx = Fixture::new();
    fx.thread(PARENT, Some(PROJECT));
    let file = fx.inside("app.txt", "base\n");
    fx.write(SCOPE, &file, "branch only\n");

    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!((handed.moved, handed.inside_worktree), (0, 1));
    assert!(list_changes(fx.root(), PARENT).is_empty());
    assert!(!fx.scope_dir_exists());
}

#[test]
fn worktree_match_ignores_verbatim_prefix_case_and_separators() {
    let fx = Fixture::new();
    fx.thread(PARENT, None);
    let file = fx.inside("app.txt", "base\n");
    fx.write(SCOPE, &file, "branch only\n");
    // canonicalize 在 Windows 上带 `\\?\` 前缀；大小写与分隔符差异也不能把它判成工作树外。
    let canonical = fx.worktree.path().canonicalize().unwrap();
    assert_eq!(fx.hand_over(&canonical).inside_worktree, 1);

    let raw = fx.worktree.path().to_string_lossy().into_owned();
    let variant = if cfg!(windows) {
        raw.to_ascii_uppercase().replace('\\', "/")
    } else {
        raw.clone()
    };
    assert!(inside_worktree(&file, Path::new(&variant)));
    assert!(inside_worktree(
        &canonical.join("x.txt"),
        fx.worktree.path()
    ));
    let sibling = PathBuf::from(format!("{raw}-extra")).join("x.txt");
    assert!(!inside_worktree(&sibling, fx.worktree.path()));
}

#[test]
fn unknown_parent_or_other_account_gets_nothing() {
    let fx = Fixture::new();
    let other_account = tempdir().unwrap();
    insert_thread(other_account.path(), PARENT, Some(PROJECT));
    let file = fx.outside("a.txt", "base\n");
    fx.write(SCOPE, &file, "sub\n");

    // 父对话不在本账号的 user.db 里：不迁移，也不写到别的账号目录。
    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!(handed.moved, 0);
    assert!(list_changes(fx.root(), PARENT).is_empty());
    assert!(!thread_dir(fx.root(), PARENT).exists());
    assert!(!thread_dir(other_account.path(), PARENT).exists());
    assert!(!fx.scope_dir_exists());
}

#[test]
fn moved_change_stays_inside_the_parent_project() {
    let fx = Fixture::new();
    fx.thread(PARENT, Some(PROJECT));
    fx.thread("neighbour", Some(OTHER_PROJECT));
    let file = fx.outside("a.txt", "base\n");
    fx.write(SCOPE, &file, "sub\n");
    fx.hand_over(fx.worktree.path());

    let path = file.to_string_lossy();
    let other =
        find_pending_in_project(fx.root(), Some(OTHER_PROJECT), &path, |_| None).expect("find");
    assert!(other.is_empty());
    assert!(list_changes(fx.root(), "neighbour").is_empty());
    let mine = find_pending_in_project(fx.root(), Some(PROJECT), &path, |_| None).expect("find");
    assert_eq!(mine.len(), 1);
}

#[test]
fn unmappable_origin_is_skipped() {
    let fx = Fixture::new();
    fx.thread(PARENT, None);
    let good = fx.outside("good.txt", "base\n");
    fx.write(SCOPE, &good, "sub\n");
    let relative = fx.outside("rel.txt", "base\n");
    fx.write(SCOPE, &relative, "sub\n");
    let dir = cache_dir_for(fx.root(), SCOPE, &relative);
    std::fs::write(dir.join(ORIGIN_FILE), "rel.txt").unwrap();
    let missing = fx.outside("missing.txt", "base\n");
    fx.write(SCOPE, &missing, "sub\n");
    std::fs::remove_file(cache_dir_for(fx.root(), SCOPE, &missing).join(ORIGIN_FILE)).unwrap();

    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!((handed.moved, handed.skipped), (1, 2));
    assert_eq!(paths(fx.root(), PARENT).len(), 1);
    assert!(!fx.scope_dir_exists());
}

/// 基线落盘时间（mtime）决定谁更早；两次写入间隔一下，免得同一时钟刻度里分不出先后。
fn tick() {
    std::thread::sleep(std::time::Duration::from_millis(30));
}

async fn churned_write(fx: &Fixture, thread: &str, path: &Path, content: &str) {
    let before = std::fs::read(path).unwrap_or_default();
    fx.write(thread, path, content);
    record_write_churn_async(fx.root(), thread, path, before, content.as_bytes().to_vec())
        .await
        .expect("churn");
}

#[tokio::test]
async fn parent_first_keeps_parent_baseline_and_sums_churn() {
    let fx = Fixture::new();
    fx.thread(PARENT, Some(PROJECT));
    let file = fx.outside("a.txt", "original\n");
    churned_write(&fx, PARENT, &file, "by-parent\n").await;
    tick();
    churned_write(&fx, SCOPE, &file, "by-sub\n").await;

    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!((handed.kept_parent, handed.replaced_parent), (1, 0));
    let changes = list_changes(fx.root(), PARENT);
    assert_eq!(changes.len(), 1);
    // 基线 original → 当前 by-sub；过程累计是两段写入之和。
    assert_eq!((changes[0].added, changes[0].removed), (1, 1));
    assert_eq!((changes[0].churn_added, changes[0].churn_removed), (2, 2));
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "by-sub\n");
    assert!(!fx.scope_dir_exists());
}

#[tokio::test]
async fn scope_first_replaces_parent_baseline_with_the_older_one() {
    let fx = Fixture::new();
    fx.thread(PARENT, Some(PROJECT));
    let file = fx.outside("a.txt", "original\n");
    // 子代理先改（工作树外），父对话随后又改了同一个文件：父对话的基线已是子代理写后的内容。
    churned_write(&fx, SCOPE, &file, "by-sub\n").await;
    tick();
    churned_write(&fx, PARENT, &file, "by-parent\n").await;

    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!((handed.kept_parent, handed.replaced_parent), (0, 1));
    let baseline = cache_dir_for(fx.root(), PARENT, &file).join(BASELINE_FILE);
    assert_eq!(std::fs::read(baseline).unwrap(), b"original\n");
    let changes = list_changes(fx.root(), PARENT);
    assert_eq!(changes.len(), 1);
    assert_eq!((changes[0].churn_added, changes[0].churn_removed), (2, 2));
    assert!(!fx.scope_dir_exists());
}

#[test]
fn scope_created_file_then_parent_edit_stays_created() {
    let fx = Fixture::new();
    fx.thread(PARENT, None);
    let file = fx.work.path().join("new.txt");
    fx.write(SCOPE, &file, "fresh\n");
    tick();
    fx.write(PARENT, &file, "fresh + parent\n");

    assert_eq!(fx.hand_over(fx.worktree.path()).replaced_parent, 1);
    let dir = cache_dir_for(fx.root(), PARENT, &file);
    assert!(dir.join(CREATED_MARKER).exists());
    assert!(!dir.join(BASELINE_FILE).exists());
    assert_eq!(list_changes(fx.root(), PARENT).len(), 1);
}

#[test]
fn deleted_parent_drops_records_but_leaves_disk_as_written() {
    let fx = Fixture::new();
    fx.thread(PARENT, Some(PROJECT));
    let file = fx.outside("a.txt", "base\n");
    fx.write(SCOPE, &file, "sub\n");
    // 父对话在子代理结束前被删：thread 行没了（cache 由 thread_delete 另行清理）。
    let conn = open_user_db(fx.root()).unwrap();
    conn.execute("DELETE FROM thread WHERE id = ?1", params![PARENT])
        .unwrap();
    drop(conn);

    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!(handed, ScopeHandover::default());
    assert!(
        !thread_dir(fx.root(), PARENT).exists(),
        "no resurrected cache"
    );
    assert!(!fx.scope_dir_exists());
    // 回退语义等同旧版整体 keep：文件保持子代理写后的内容，不还原。
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "sub\n");
}

#[test]
fn grandchild_edits_land_on_the_top_level_thread() {
    // 子代理派生时 parent_thread_id 取的是请求所在的真实对话（current_thread_id），作用域本身
    // 不会成为父层：孙代理结束时直接交给最外层对话。中间一层（这里是父对话的会话工作树）里的
    // 文件对孙代理来说在它自己的工作树之外，按已落盘迁过去。
    let fx = Fixture::new();
    fx.thread(PARENT, Some(PROJECT));
    let middle = tempdir().unwrap();
    let in_middle = middle.path().join("mid.txt");
    std::fs::write(&in_middle, "base\n").unwrap();
    fx.write(SCOPE, &in_middle, "grandchild\n");
    let in_own = fx.inside("own.txt", "base\n");
    fx.write(SCOPE, &in_own, "branch only\n");

    let handed = fx.hand_over(fx.worktree.path());
    assert_eq!((handed.moved, handed.inside_worktree), (1, 1));
    let moved = paths(fx.root(), PARENT);
    assert_eq!(moved.len(), 1);
    assert!(moved[0].ends_with("mid.txt"));
}

#[test]
fn scope_id_as_parent_is_not_a_migration_target() {
    // 万一把另一个作用域当父层传进来：它不在 thread 表里，不迁移（不会挂到中间层的作用域名下）。
    let fx = Fixture::new();
    let middle_scope = "worktree-middle1";
    let file = fx.outside("a.txt", "base\n");
    fx.write(SCOPE, &file, "sub\n");
    let handed = hand_over_scope(fx.root(), SCOPE, middle_scope, fx.worktree.path());
    assert_eq!(handed.moved, 0);
    assert!(!thread_dir(fx.root(), middle_scope).exists());
    assert!(!fx.scope_dir_exists());
}

#[test]
fn invalid_ids_do_nothing() {
    let fx = Fixture::new();
    fx.thread(PARENT, None);
    let file = fx.outside("a.txt", "base\n");
    fx.write(SCOPE, &file, "sub\n");
    let none = hand_over_scope(fx.root(), "..", PARENT, fx.worktree.path());
    assert_eq!(none, ScopeHandover::default());
    let bad_parent = hand_over_scope(fx.root(), SCOPE, "../x", fx.worktree.path());
    assert_eq!(bad_parent.moved, 0);
    assert!(!fx.scope_dir_exists());
}
