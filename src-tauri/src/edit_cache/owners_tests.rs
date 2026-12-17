use super::*;
use crate::edit_cache::{keep_changes, snapshot_before_write};
use rusqlite::params;
use std::path::PathBuf;
use tempfile::{tempdir, TempDir};

const PROJECT: &str = "ws-a";
const OTHER_PROJECT: &str = "ws-b";

struct Fixture {
    user: TempDir,
    work: TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self {
            user: tempdir().expect("user root"),
            work: tempdir().expect("work"),
        }
    }

    fn root(&self) -> &Path {
        self.user.path()
    }

    fn file(&self, name: &str, content: &str) -> PathBuf {
        let path = self.work.path().join(name);
        std::fs::write(&path, content).expect("seed");
        path
    }

    fn thread(&self, id: &str, title: &str, workspace: Option<&str>) {
        let conn = open_user_db(self.root()).expect("db");
        conn.execute(
            "INSERT INTO thread (id, title, meta_json, updated_at, workspace_uuid) \
             VALUES (?1, ?2, '{}', '1', ?3)",
            params![id, title, workspace],
        )
        .expect("insert thread");
    }

    fn agent_write(&self, thread: &str, path: &Path, content: &str) {
        snapshot_before_write(self.root(), thread, path).expect("snapshot");
        std::fs::write(path, content).expect("write");
    }

    fn find(&self, workspace: Option<&str>, path: &Path) -> Vec<EditChangeOwner> {
        find_pending_in_project(self.root(), workspace, &path.to_string_lossy(), |_| None)
            .expect("find")
    }
}

#[test]
fn finds_pending_change_in_another_thread_of_the_project() {
    let fx = Fixture::new();
    fx.thread("t1", "改样式", Some(PROJECT));
    fx.thread("t2", "空对话", Some(PROJECT));
    let file = fx.file("a.txt", "base\n");
    fx.agent_write("t1", &file, "edited\n");

    let found = fx.find(Some(PROJECT), &file);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].thread_id, "t1");
    assert_eq!(found[0].title.as_deref(), Some("改样式"));
    assert_eq!(found[0].parent_thread_id, None);
    assert_eq!((found[0].change.added, found[0].change.removed), (1, 1));
}

#[test]
fn returns_nothing_when_no_thread_has_a_pending_change() {
    let fx = Fixture::new();
    fx.thread("t1", "T", Some(PROJECT));
    let file = fx.file("a.txt", "base\n");
    assert!(fx.find(Some(PROJECT), &file).is_empty());

    fx.agent_write("t1", &file, "edited\n");
    keep_changes(fx.root(), "t1", None);
    assert!(fx.find(Some(PROJECT), &file).is_empty());

    // 写回基线后不算改动。
    fx.agent_write("t1", &file, "again\n");
    std::fs::write(&file, "edited\n").expect("restore");
    assert!(fx.find(Some(PROJECT), &file).is_empty());
}

#[test]
fn lists_every_owning_thread_newest_first() {
    let fx = Fixture::new();
    fx.thread("old", "旧", Some(PROJECT));
    fx.thread("new", "", Some(PROJECT));
    let file = fx.file("a.txt", "base\n");
    fx.agent_write("old", &file, "v1\n");
    std::thread::sleep(std::time::Duration::from_millis(20));
    fx.agent_write("new", &file, "v2\n");

    let found = fx.find(Some(PROJECT), &file);
    let ids: Vec<&str> = found.iter().map(|o| o.thread_id.as_str()).collect();
    assert_eq!(ids, vec!["new", "old"]);
    assert_eq!(found[0].title, None);
    assert!(found[0].updated_at >= found[1].updated_at);
}

#[test]
fn only_looks_at_threads_of_the_requested_project() {
    let fx = Fixture::new();
    fx.thread("mine", "本项目", Some(PROJECT));
    fx.thread("theirs", "别的项目", Some(OTHER_PROJECT));
    fx.thread("global", "全局", None);
    let file = fx.file("a.txt", "base\n");
    fx.agent_write("theirs", &file, "x\n");
    fx.agent_write("global", &file, "y\n");
    // 缓存里有、但 thread 表里没有的对话（已删 / 别的账号残留）也不算。
    fx.agent_write("ghost", &file, "z\n");

    assert!(fx.find(Some(PROJECT), &file).is_empty());
    let global = fx.find(None, &file);
    assert_eq!(global.len(), 1);
    assert_eq!(global[0].thread_id, "global");

    fx.agent_write("mine", &file, "w\n");
    let mine = fx.find(Some(PROJECT), &file);
    assert_eq!(mine.len(), 1);
    assert_eq!(mine[0].thread_id, "mine");
}

#[test]
fn subagent_scope_is_attributed_to_its_parent_thread() {
    let fx = Fixture::new();
    fx.thread("parent", "主对话", Some(PROJECT));
    let file = fx.file("a.txt", "base\n");
    fx.agent_write("worktree-abc", &file, "sub\n");

    let found = find_pending_in_project(fx.root(), Some(PROJECT), &file.to_string_lossy(), |id| {
        (id == "worktree-abc").then(|| "parent".to_string())
    })
    .expect("find");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].thread_id, "worktree-abc");
    assert_eq!(found[0].parent_thread_id.as_deref(), Some("parent"));
    assert_eq!(found[0].title.as_deref(), Some("主对话"));
}

#[test]
fn matches_paths_written_with_other_separators_or_drive_case() {
    assert_eq!(normalized(r"D:\ws\a.txt"), normalized("d:/ws/a.txt"));
    assert_eq!(normalized("/tmp/x/"), "/tmp/x");
    assert_ne!(normalized("D:/ws/A.txt"), normalized("d:/ws/a.txt"));
}
