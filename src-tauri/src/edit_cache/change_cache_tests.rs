use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::*;
use crate::edit_cache::changes::record_churn;
use crate::edit_cache::{cache_dir_for, keep_changes, list_changes, set_baseline};
use crate::edit_cache::{snapshot_before_write, EditChange};

/// 远超 [`CHANGE_CACHE_RACY_WINDOW`]，让文件"旧"到可以进缓存。
const AGED: Duration = Duration::from_secs(3600);
const THREAD: &str = "t1";

struct Sandbox {
    root: PathBuf,
}

impl Sandbox {
    fn new(name: &str) -> Self {
        let root =
            std::env::temp_dir().join(format!("ec_change_cache_{name}_{}", std::process::id()));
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

    fn entry_dir(&self, path: &Path) -> PathBuf {
        cache_dir_for(&self.user_root(), THREAD, path)
    }

    /// 模拟安全网关：写前快照，落盘，再累加过程增删行。
    fn agent_write(&self, path: &Path, content: &str) {
        let before = std::fs::read(path).unwrap_or_default();
        snapshot_before_write(&self.user_root(), THREAD, path).unwrap();
        std::fs::write(path, content).unwrap();
        record_churn(&self.entry_dir(path), &before, content.as_bytes()).unwrap();
    }

    /// 把指纹涉及的文件都改到 `ago` 之前，越过刚改过不缓存的窗口。
    fn age(&self, path: &Path, ago: Duration) {
        let dir = self.entry_dir(path);
        for file in [
            dir.join(BASELINE_FILE),
            dir.join(CHURN_FILE),
            path.to_owned(),
        ] {
            if file.exists() {
                set_mtime(&file, SystemTime::now() - ago);
            }
        }
    }

    fn list(&self) -> Vec<EditChange> {
        list_changes(&self.user_root(), THREAD)
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn set_mtime(path: &Path, at: SystemTime) {
    std::fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(at)
        .unwrap();
}

fn mtime(path: &Path) -> SystemTime {
    std::fs::metadata(path).unwrap().modified().unwrap()
}

fn stats(changes: &[EditChange]) -> Vec<(u32, u32)> {
    changes.iter().map(|c| (c.added, c.removed)).collect()
}

#[test]
fn second_listing_is_served_from_the_cache_with_the_same_result() {
    let sb = Sandbox::new("hit");
    let file = sb.file("a.txt");
    std::fs::write(&file, "one\ntwo\n").unwrap();
    sb.agent_write(&file, "one\nTWO\nthree\n");
    sb.age(&file, AGED);

    let first = sb.list();
    assert!(is_cached(&sb.entry_dir(&file)));
    assert_eq!(sb.list(), first);
    assert_eq!(stats(&first), vec![(2, 1)]);

    // 指纹完全相同（长度与修改时间都不变）时不再读内容：证明第二次确实走了缓存。
    let at = mtime(&file);
    std::fs::write(&file, "ONE\nTWO\nTHREE\n").unwrap();
    set_mtime(&file, at);
    assert_eq!(sb.list(), first);
}

#[test]
fn recently_modified_files_are_not_cached() {
    let sb = Sandbox::new("racy");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write(&file, "edited\n");

    assert_eq!(sb.list().len(), 1);
    assert!(!is_cached(&sb.entry_dir(&file)));
}

#[test]
fn length_change_refreshes_line_stats() {
    let sb = Sandbox::new("len");
    let file = sb.file("a.txt");
    std::fs::write(&file, "a\nb\n").unwrap();
    sb.agent_write(&file, "a\nB\n");
    sb.age(&file, AGED);
    assert_eq!(stats(&sb.list()), vec![(1, 1)]);

    std::fs::write(&file, "a\nB\nc\nd\n").unwrap();
    sb.age(&file, AGED);
    assert_eq!(stats(&sb.list()), vec![(3, 1)]);
}

#[test]
fn same_length_rewrite_with_new_mtime_refreshes_line_stats() {
    let sb = Sandbox::new("mtime");
    let file = sb.file("a.txt");
    std::fs::write(&file, "a\nb\nc\n").unwrap();
    sb.agent_write(&file, "A\nb\nc\n");
    sb.age(&file, AGED * 2);
    assert_eq!(stats(&sb.list()), vec![(1, 1)]);

    let before = mtime(&file);
    std::fs::write(&file, "A\nB\nC\n").unwrap();
    set_mtime(&file, before + AGED);
    assert_eq!(stats(&sb.list()), vec![(3, 3)]);

    // 改回与基线一致：「没有改动」同样按新指纹重算。
    std::fs::write(&file, "a\nb\nc\n").unwrap();
    set_mtime(&file, before + AGED / 2);
    assert!(sb.list().is_empty());
}

#[test]
fn partial_keep_with_same_length_baseline_refreshes_line_stats() {
    let sb = Sandbox::new("partial");
    let file = sb.file("a.txt");
    std::fs::write(&file, "a\nb\n").unwrap();
    sb.agent_write(&file, "A\nB\n");
    sb.age(&file, AGED);
    assert_eq!(stats(&sb.list()), vec![(2, 2)]);

    // 重设基线会把它的修改时间改回记录时间，长度也没变，只能靠显式失效。
    let user = sb.user_root();
    let path = file.to_string_lossy().into_owned();
    assert!(set_baseline(&user, THREAD, &path, "A\nb\n").unwrap());
    assert_eq!(stats(&sb.list()), vec![(1, 1)]);
}

#[test]
fn keep_drops_the_entry_and_its_cache() {
    let sb = Sandbox::new("keep");
    let file = sb.file("a.txt");
    std::fs::write(&file, "base\n").unwrap();
    sb.agent_write(&file, "v1\n");
    sb.age(&file, AGED);
    assert_eq!(sb.list().len(), 1);
    assert!(is_cached(&sb.entry_dir(&file)));

    assert_eq!(keep_changes(&sb.user_root(), THREAD, None), 1);
    assert!(!is_cached(&sb.entry_dir(&file)));
    assert!(sb.list().is_empty());
}
