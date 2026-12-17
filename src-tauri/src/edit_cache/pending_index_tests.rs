//! 跨对话查找改走进程内索引后，结果与修复前的整扫逐条对拍；重复查找不再读目录；
//! 索引建好之后别的对话新写的待审改动照样查得到（回归）。

use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rusqlite::params;
use tempfile::{tempdir, TempDir};

use super::dir_reads;
use crate::edit_cache::changes::{change_of, read_entries};
use crate::edit_cache::constants::{CHURN_FILE, EDITS_SUBDIR};
use crate::edit_cache::owners::normalized;
use crate::edit_cache::{
    find_pending_in_project, hand_over_scope, keep_changes, purge_thread, snapshot_before_write,
    source_dir_name, undo_changes, EditChangeOwner,
};
use crate::state::paths::CACHE;
use crate::storage::db::{open_user_db, threads_in_workspace};

const PROJECT: &str = "ws-a";
const OTHER_PROJECT: &str = "ws-b";
const SCOPE: &str = "worktree-x";
const SCOPE_PARENT: &str = "t-a";
const HIDDEN_META: &str = r#"{"hidden":true}"#;
const PLAIN_META: &str = "{}";
const REPEATED_LOOKUPS: usize = 10;
const WORKSPACES: [Option<&str>; 3] = [Some(PROJECT), Some(OTHER_PROJECT), None];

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

    fn thread(&self, id: &str, workspace: Option<&str>, meta: &str) {
        let conn = open_user_db(self.root()).expect("db");
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, workspace_uuid) \
             VALUES (?1, ?1, ?2, '1', ?3)",
            params![id, meta, workspace],
        )
        .expect("insert thread");
    }

    fn delete_thread_row(&self, id: &str) {
        let conn = open_user_db(self.root()).expect("db");
        conn.execute("DELETE FROM thread WHERE id = ?1", params![id])
            .expect("delete thread");
    }

    fn file(&self, name: &str, content: Option<&str>) -> PathBuf {
        let path = self.work.path().join(name);
        if let Some(content) = content {
            std::fs::write(&path, content).expect("seed");
        }
        path
    }

    fn write(&self, thread: &str, path: &Path, content: &str) {
        snapshot_before_write(self.root(), thread, path).expect("snapshot");
        std::fs::write(path, content).expect("write");
    }

    fn find(&self, workspace: Option<&str>, path: &Path) -> Vec<EditChangeOwner> {
        find_pending_in_project(
            self.root(),
            workspace,
            &path.to_string_lossy(),
            scope_parent,
        )
        .expect("find")
    }
}

fn scope_parent(id: &str) -> Option<String> {
    (id == SCOPE).then(|| SCOPE_PARENT.to_string())
}

fn millis_of(time: std::time::SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or_default()
}

/// 修复前的整扫实现（逐行照搬），只用于对拍。
fn full_scan(user_root: &Path, workspace: Option<&str>, path: &str) -> Vec<EditChangeOwner> {
    let conn = open_user_db(user_root).expect("db");
    let titles: HashMap<String, String> = threads_in_workspace(&conn, workspace.unwrap_or(""))
        .expect("threads")
        .into_iter()
        .collect();
    drop(conn);
    let Ok(dirs) = std::fs::read_dir(user_root.join(CACHE).join(EDITS_SUBDIR)) else {
        return Vec::new();
    };
    let wanted = normalized(path);
    let wanted_dir = source_dir_name(Path::new(path));
    let mut found = Vec::new();
    for dir in dirs.flatten().filter(|d| d.path().is_dir()) {
        let thread_id = dir.file_name().to_string_lossy().into_owned();
        let parent = scope_parent(&thread_id);
        let Some(title) = titles.get(parent.as_deref().unwrap_or(&thread_id)) else {
            continue;
        };
        let entries = read_entries(user_root, &thread_id);
        let hit = entries.iter().find(|e| {
            e.dir.file_name().is_some_and(|n| n == wanted_dir.as_str())
                || normalized(&e.path) == wanted
        });
        let Some(entry) = hit else { continue };
        let Some(change) = change_of(entry) else {
            continue;
        };
        let written = std::fs::metadata(entry.dir.join(CHURN_FILE))
            .and_then(|m| m.modified())
            .unwrap_or(entry.recorded_at);
        found.push(EditChangeOwner {
            thread_id,
            parent_thread_id: parent,
            title: (!title.is_empty()).then(|| title.clone()),
            change,
            updated_at: millis_of(written.max(entry.recorded_at)),
        });
    }
    found.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    found
}

/// 同一时刻写入的并列项在两种实现里的先后取决于读目录顺序，比较前按（时间倒序, id）排齐。
fn canonical(mut owners: Vec<EditChangeOwner>) -> Vec<EditChangeOwner> {
    owners.sort_by_key(|o| (Reverse(o.updated_at), o.thread_id.clone()));
    owners
}

fn assert_parity(fx: &Fixture, files: &[&Path], step: &str) {
    for workspace in WORKSPACES {
        for file in files {
            let expected = canonical(full_scan(fx.root(), workspace, &file.to_string_lossy()));
            let actual = canonical(fx.find(workspace, file));
            assert_eq!(actual, expected, "{step}: {workspace:?} {}", file.display());
        }
    }
}

#[test]
fn index_matches_full_scan_across_threads_deletes_and_cleanups() {
    let fx = Fixture::new();
    fx.thread("t-a", Some(PROJECT), PLAIN_META);
    fx.thread("t-b", Some(PROJECT), PLAIN_META);
    fx.thread("t-hidden", Some(PROJECT), HIDDEN_META);
    fx.thread("t-other", Some(OTHER_PROJECT), PLAIN_META);
    fx.thread("t-global", None, PLAIN_META);
    let f1 = fx.file("f1.txt", Some("one\n"));
    let f2 = fx.file("f2.txt", Some("two\n"));
    let f3 = fx.file("f3.txt", Some("three\n"));
    let fresh = fx.file("fresh.txt", None);
    let files = [f1.as_path(), f2.as_path(), f3.as_path(), fresh.as_path()];

    // 第一次查找之前就有的记录：懒构建整扫进索引。
    fx.write("t-a", &f1, "a1\n");
    fx.write("t-a", &f2, "a2\n");
    fx.write("t-b", &f1, "b1\n");
    fx.write("t-hidden", &f3, "h3\n");
    fx.write("t-other", &f1, "o1\n");
    fx.write("t-global", &f2, "g2\n");
    fx.write("t-ghost", &f1, "ghost\n");
    fx.write(SCOPE, &f3, "scope3\n");
    assert_parity(&fx, &files, "lazy build");

    // 索引建好之后：已有对话写新文件、新对话、新建文件。
    fx.write("t-b", &f2, "b2\n");
    fx.thread("t-c", Some(PROJECT), PLAIN_META);
    fx.write("t-c", &f3, "c3\n");
    fx.write("t-a", &fresh, "new\n");
    assert_parity(&fx, &files, "incremental writes");

    // 保留 / 撤销 / 写回基线。
    let kept = [f1.to_string_lossy().into_owned()];
    keep_changes(fx.root(), "t-a", Some(kept.as_slice()));
    undo_changes(fx.root(), "t-b", None, |_| true);
    std::fs::write(&f2, "two\n").expect("restore f2");
    assert_parity(&fx, &files, "keep / undo / restore");

    // 删除对话：清缓存目录、只删对话行（目录还在）；子代理作用域交接给父对话。
    purge_thread(fx.root(), "t-hidden").expect("purge");
    fx.delete_thread_row("t-c");
    hand_over_scope(fx.root(), SCOPE, SCOPE_PARENT, fx.worktree.path());
    assert_parity(&fx, &files, "purge / delete / handover");

    // 保留后同一对话再改同一文件：旁注重写，基线重新记录。
    fx.write("t-a", &f1, "a1-again\n");
    assert_parity(&fx, &files, "rewrite after keep");
}

#[test]
fn repeated_lookups_do_not_read_directories_again() {
    let fx = Fixture::new();
    fx.thread("t-a", Some(PROJECT), PLAIN_META);
    fx.thread("t-b", Some(PROJECT), PLAIN_META);
    let f1 = fx.file("f1.txt", Some("one\n"));
    let f2 = fx.file("f2.txt", Some("two\n"));
    fx.write("t-a", &f1, "a1\n");
    fx.write("t-b", &f2, "b2\n");

    let before = dir_reads();
    assert_eq!(fx.find(Some(PROJECT), &f1).len(), 1);
    let built = dir_reads();
    assert!(built > before, "first lookup builds the index");
    for _ in 0..REPEATED_LOOKUPS {
        assert_eq!(fx.find(Some(PROJECT), &f1).len(), 1);
        assert_eq!(fx.find(Some(PROJECT), &f2).len(), 1);
    }
    fx.write("t-b", &f1, "b1\n");
    assert_eq!(fx.find(Some(PROJECT), &f1).len(), 2);
    assert_eq!(
        dir_reads(),
        built,
        "later lookups never traverse cache/edits"
    );
}

/// 回归：编辑器标签照样能看到**别的对话**对同一文件的待审改动——包括索引建好之后才写的。
#[test]
fn regression_other_thread_pending_change_stays_visible_after_index_built() {
    let fx = Fixture::new();
    fx.thread("t-current", Some(PROJECT), PLAIN_META);
    fx.thread("t-other", Some(PROJECT), PLAIN_META);
    let file = fx.file("shared.txt", Some("base\n"));
    assert!(fx.find(Some(PROJECT), &file).is_empty());

    fx.write("t-other", &file, "edited elsewhere\n");
    let found = fx.find(Some(PROJECT), &file);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].thread_id, "t-other");
    assert_eq!((found[0].change.added, found[0].change.removed), (1, 1));

    keep_changes(fx.root(), "t-other", None);
    assert!(fx.find(Some(PROJECT), &file).is_empty());
}
