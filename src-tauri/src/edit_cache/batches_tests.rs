use std::path::{Path, PathBuf};

use super::*;
use crate::edit_cache::{keep_changes, list_changes, snapshot_before_write};

struct Scratch {
    root: PathBuf,
}

impl Scratch {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("ec_batches_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("work")).unwrap();
        Self { root }
    }

    fn user_root(&self) -> PathBuf {
        self.root.join("user")
    }

    fn file(&self, name: &str) -> PathBuf {
        self.root.join("work").join(name)
    }

    fn agent_write(&self, path: &Path, content: &str) {
        snapshot_before_write(&self.user_root(), THREAD, path).unwrap();
        std::fs::write(path, content).unwrap();
    }

    fn batch_write(&self, batch: &str, path: &Path, content: &str) {
        snapshot_for_batch(&self.user_root(), THREAD, batch, path).unwrap();
        std::fs::write(path, content).unwrap();
    }

    fn record(&self, batch: &str) {
        let entry = EditBatch {
            id: batch.to_string(),
            label: format!("label-{batch}"),
            created_at_ms: 1,
            paths: Vec::new(),
        };
        record_batch(&self.user_root(), THREAD, &entry).unwrap();
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

const THREAD: &str = "t-batch";

fn path_of(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

#[test]
fn undo_batch_keeps_earlier_agent_edits() {
    let sc = Scratch::new("keep_agent");
    let file = sc.file("a.txt");
    std::fs::write(&file, "user\n").unwrap();
    sc.agent_write(&file, "agent\n");
    sc.batch_write("b1", &file, "merged\n");
    sc.record("b1");

    let batches = list_batches(&sc.user_root(), THREAD);
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].label, "label-b1");
    assert_eq!(batches[0].paths, vec![path_of(&file)]);

    let out = undo_batch(&sc.user_root(), THREAD, "b1", None, |_| true);
    assert_eq!(out.restored, 1);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "agent\n");
    // 主 Agent 的改动还在改动列表里，批次本身已经没有可撤的文件。
    assert_eq!(list_changes(&sc.user_root(), THREAD).len(), 1);
    assert!(list_batches(&sc.user_root(), THREAD).is_empty());
}

/// 两批写入交叠：每批只列出留有自己快照的文件，同一文件可同时出现在两批里。
#[test]
fn list_batches_groups_files_per_batch_in_one_pass() {
    let sc = Scratch::new("grouped");
    let (a, b, c) = (sc.file("a.txt"), sc.file("b.txt"), sc.file("c.txt"));
    std::fs::write(&a, "a0\n").unwrap();
    sc.batch_write("b1", &a, "a1\n");
    sc.batch_write("b1", &b, "b1\n");
    sc.batch_write("b2", &a, "a2\n");
    sc.batch_write("b2", &c, "c2\n");
    sc.record("b1");
    sc.record("b2");

    let batches = list_batches(&sc.user_root(), THREAD);
    let paths = |id: &str| {
        let mut p = batches.iter().find(|x| x.id == id).unwrap().paths.clone();
        p.sort();
        p
    };
    assert_eq!(batches.len(), 2);
    assert_eq!(paths("b1"), vec![path_of(&a), path_of(&b)]);
    assert_eq!(paths("b2"), vec![path_of(&a), path_of(&c)]);
    assert_eq!(batch_id_of("batch-b1.snap"), Some("b1"));
    assert_eq!(batch_id_of("batch-b1.new"), Some("b1"));
    assert_eq!(batch_id_of("baseline"), None);
}

#[test]
fn undo_batch_deletes_created_files_and_clears_listing() {
    let sc = Scratch::new("created");
    let file = sc.file("new.txt");
    sc.batch_write("b2", &file, "fresh\n");
    sc.record("b2");
    assert_eq!(list_changes(&sc.user_root(), THREAD).len(), 1);

    let out = undo_batch(&sc.user_root(), THREAD, "b2", None, |_| true);
    assert_eq!(out.restored, 1);
    assert!(!file.exists());
    assert!(list_changes(&sc.user_root(), THREAD).is_empty());
}

#[test]
fn undo_batch_respects_path_filter_and_write_permission() {
    let sc = Scratch::new("filter");
    let a = sc.file("a.txt");
    let b = sc.file("b.txt");
    std::fs::write(&a, "a0\n").unwrap();
    std::fs::write(&b, "b0\n").unwrap();
    sc.batch_write("b3", &a, "a1\n");
    sc.batch_write("b3", &b, "b1\n");
    sc.record("b3");

    let only_a = [path_of(&a)];
    let denied = undo_batch(&sc.user_root(), THREAD, "b3", Some(&only_a), |_| false);
    assert_eq!(denied.failed, vec![path_of(&a)]);
    assert_eq!(std::fs::read_to_string(&a).unwrap(), "a1\n");

    let out = undo_batch(&sc.user_root(), THREAD, "b3", Some(&only_a), |_| true);
    assert_eq!(out.restored, 1);
    assert_eq!(std::fs::read_to_string(&a).unwrap(), "a0\n");
    assert_eq!(std::fs::read_to_string(&b).unwrap(), "b1\n");
    assert_eq!(
        list_batches(&sc.user_root(), THREAD)[0].paths,
        vec![path_of(&b)]
    );
}

#[test]
fn keep_clears_batch_snapshots() {
    let sc = Scratch::new("keep");
    let file = sc.file("a.txt");
    std::fs::write(&file, "0\n").unwrap();
    sc.batch_write("b4", &file, "1\n");
    sc.record("b4");

    keep_changes(&sc.user_root(), THREAD, None);
    assert!(list_batches(&sc.user_root(), THREAD).is_empty());
    let dir = crate::edit_cache::cache_dir_for(&sc.user_root(), THREAD, &file);
    assert!(!dir.join("batch-b4.snap").exists());
}

#[test]
fn rejects_unsafe_batch_ids() {
    let sc = Scratch::new("ids");
    let file = sc.file("a.txt");
    assert!(snapshot_for_batch(&sc.user_root(), THREAD, "../x", &file).is_err());
    assert_eq!(
        undo_batch(&sc.user_root(), THREAD, "", None, |_| true).restored,
        0
    );
}
