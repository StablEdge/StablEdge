//! `changed_files` / `changed_files_overflow` 的聚合、截断，以及 gitignore 目录内修改上报的单测。

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use notify::event::{CreateKind, DataChange, Flag, ModifyKind, RemoveKind};
use notify::{Event, EventKind};

use super::batch::{Batch, BatchTiming};
use super::ignore_rules::IgnoreRules;

/// 测试里把上限压小，便于构造截断。
const FILE_CAP: usize = 3;

const TIMING: BatchTiming = BatchTiming {
    debounce: Duration::from_millis(200),
    max_latency: Duration::from_millis(600),
    max_dirs: 200,
    max_files: FILE_CAP,
};

const CONTENT: EventKind = EventKind::Modify(ModifyKind::Data(DataChange::Content));

fn project() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::write(root.join(".gitignore"), "*.log\nbuild/\ndist/\n").unwrap();
    for sub in [
        "src",
        "build/sub",
        "dist",
        "dist/node_modules/pkg",
        "node_modules/pkg",
        "target/debug",
        "target-codegen",
        ".git",
    ] {
        std::fs::create_dir_all(root.join(sub)).unwrap();
    }
    (dir, root)
}

fn event(kind: EventKind, path: &Path) -> Event {
    Event::new(kind).add_path(path.to_path_buf())
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn write(path: &Path) {
    std::fs::write(path, "x").unwrap();
}

#[test]
fn changed_files_are_merged_deduplicated_and_sorted() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    let a = root.join("src/a.html");
    let b = root.join("src/b.html");
    write(&a);
    write(&b);
    batch.absorb(&rules, &event(CONTENT, &b), now);
    batch.absorb(&rules, &event(CONTENT, &a), now);
    batch.absorb(&rules, &event(EventKind::Create(CreateKind::File), &a), now);
    batch.absorb(&rules, &event(CONTENT, &b), now);
    // 目录自身的事件不算变更文件。
    batch.absorb(&rules, &event(CONTENT, &root.join("src")), now);
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.changed_files, vec![text(&a), text(&b)]);
    assert!(!payload.changed_files_overflow);
    // 原有字段语义不变。
    assert_eq!(payload.dirs, vec![text(&root.join("src"))]);
    assert!(payload.tracked_changed);
    assert!(!payload.overflow);
    // 取出后清空，下一批从头算。
    assert!(batch.take("R").is_none());
}

#[test]
fn deleted_files_are_listed_in_changed_files_too() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let gone = root.join("src/gone.html");
    batch.absorb(
        &rules,
        &event(EventKind::Remove(RemoveKind::File), &gone),
        Instant::now(),
    );
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.changed_files, vec![text(&gone)]);
    assert_eq!(payload.removed, vec![text(&gone)]);
}

#[test]
fn changed_files_are_truncated_at_cap_with_overflow_flag() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    let files: Vec<PathBuf> = (0..FILE_CAP + 2)
        .map(|index| root.join("src").join(format!("f{index}.html")))
        .collect();
    for file in &files {
        write(file);
        batch.absorb(&rules, &event(CONTENT, file), now);
    }
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.changed_files.len(), FILE_CAP);
    assert!(payload.changed_files_overflow);
    assert!(!payload.overflow, "文件列表截断不影响目录列表的 overflow");
}

#[test]
fn repeating_listed_file_at_cap_does_not_overflow() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    for index in 0..FILE_CAP {
        let file = root.join("src").join(format!("f{index}.html"));
        write(&file);
        batch.absorb(&rules, &event(CONTENT, &file), now);
        batch.absorb(&rules, &event(CONTENT, &file), now);
    }
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.changed_files.len(), FILE_CAP);
    assert!(!payload.changed_files_overflow);
}

#[test]
fn content_change_inside_gitignored_dir_is_reported() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    let page = root.join("dist/index.html");
    let nested = root.join("build/sub/app.html");
    write(&page);
    write(&nested);
    assert!(rules.in_rule_ignored_dir(&page));
    batch.absorb(&rules, &event(CONTENT, &page), now);
    batch.absorb(&rules, &event(CONTENT, &nested), now);
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.changed_files, vec![text(&nested), text(&page)]);
    // 只报变更文件：不重读目录、不动 git 状态。
    assert!(payload.dirs.is_empty() && payload.removed.is_empty());
    assert!(!payload.tracked_changed);
    assert!(!payload.overflow && !payload.changed_files_overflow);
}

#[test]
fn create_and_remove_inside_gitignored_dir_stay_dropped() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    let fresh = root.join("dist/chunk-1.js");
    write(&fresh);
    batch.absorb(
        &rules,
        &event(EventKind::Create(CreateKind::File), &fresh),
        now,
    );
    batch.absorb(
        &rules,
        &event(
            EventKind::Remove(RemoveKind::File),
            &root.join("dist/old.js"),
        ),
        now,
    );
    // 规则忽略目录自身的 mtime 变化也不出批。
    batch.absorb(&rules, &event(CONTENT, &root.join("build/sub")), now);
    assert!(batch.take("R").is_none());
}

#[test]
fn fixed_dirs_content_changes_are_still_dropped() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    let noisy = [
        root.join(".git/index"),
        root.join("node_modules/pkg/a.js"),
        root.join("target/debug/app.exe"),
        root.join("target-codegen/x.o"),
        // 规则忽略目录里再套固定目录，照样整条丢弃。
        root.join("dist/node_modules/pkg/a.js"),
    ];
    for path in &noisy {
        write(path);
        assert!(!rules.in_rule_ignored_dir(path), "{}", path.display());
        batch.absorb(&rules, &event(CONTENT, path), now);
    }
    assert!(batch.take("R").is_none());
}

#[test]
fn rescan_marks_changed_files_incomplete() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let rescan = Event::new(EventKind::Other).set_flag(Flag::Rescan);
    batch.absorb(&rules, &rescan, Instant::now());
    let payload = batch.take("R").unwrap();
    assert!(payload.overflow);
    assert!(payload.changed_files_overflow);
    assert!(payload.changed_files.is_empty());
}

#[test]
fn payload_serializes_new_fields_alongside_old_ones() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let file = root.join("src/a.html");
    write(&file);
    batch.absorb(&rules, &event(CONTENT, &file), Instant::now());
    let json = serde_json::to_value(batch.take("R").unwrap()).unwrap();
    for key in [
        "root",
        "dirs",
        "removed",
        "overflow",
        "tracked_changed",
        "stopped",
        "changed_files",
        "changed_files_overflow",
    ] {
        assert!(json.get(key).is_some(), "缺少字段 {key}");
    }
    assert_eq!(json["changed_files"][0], text(&file));
    assert_eq!(json["changed_files_overflow"], false);
}
