//! 忽略规则、去抖合并、出错降级与总开关的单测。

use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::event::{CreateKind, DataChange, Flag, ModifyKind, RemoveKind, RenameMode};
use notify::{Event, EventKind};

use super::batch::{Batch, BatchTiming};
use super::constants::ATOMIC_WRITE_TEMP_PREFIX;
use super::ignore_rules::{is_atomic_write_temp, is_fixed_ignored_dir, IgnoreRules, Verdict};
use super::types::FsWatchChangedPayload;
use super::worker::{run_loop, Sink};

const TIMING: BatchTiming = BatchTiming {
    debounce: Duration::from_millis(200),
    max_latency: Duration::from_millis(600),
    max_dirs: 3,
    max_files: 3,
};

fn project() -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    std::fs::write(root.join(".gitignore"), "*.log\nbuild/\n").unwrap();
    for sub in ["src", "build", "node_modules/pkg", "target-codegen", ".git"] {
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

#[test]
fn fixed_dirs_are_ignored_by_name() {
    assert!(is_fixed_ignored_dir(".git"));
    assert!(is_fixed_ignored_dir("node_modules"));
    assert!(is_fixed_ignored_dir("target"));
    assert!(is_fixed_ignored_dir("target-codegen"));
    assert!(!is_fixed_ignored_dir("src"));
    assert!(!is_fixed_ignored_dir("my-target"));
}

#[test]
fn changes_inside_ignored_dirs_are_dropped() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    assert_eq!(
        rules.classify(&root.join("node_modules/pkg/a.js")),
        Verdict::Drop
    );
    assert_eq!(
        rules.classify(&root.join("target-codegen/x.o")),
        Verdict::Drop
    );
    assert_eq!(rules.classify(&root.join(".git/index")), Verdict::Drop);
    assert_eq!(rules.classify(&root.join("build/out.bin")), Verdict::Drop);
    assert_eq!(
        rules.classify(Path::new("Z:/elsewhere/a.txt")),
        Verdict::Drop
    );
}

#[test]
fn ignored_entries_themselves_still_refresh_their_parent() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    assert_eq!(
        rules.classify(&root.join("node_modules")),
        Verdict::StructureOnly
    );
    assert_eq!(rules.classify(&root.join(".git")), Verdict::StructureOnly);
    assert_eq!(
        rules.classify(&root.join("debug.log")),
        Verdict::StructureOnly
    );
    assert_eq!(rules.classify(&root.join("build")), Verdict::StructureOnly);
    assert_eq!(rules.classify(&root.join("src/main.rs")), Verdict::Track);
}

#[test]
fn atomic_write_temp_files_are_dropped() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let temp_name = format!("{ATOMIC_WRITE_TEMP_PREFIX}0123abcd");
    assert!(is_atomic_write_temp(&temp_name));
    assert!(!is_atomic_write_temp("page.html"));
    assert_eq!(rules.classify(&root.join(&temp_name)), Verdict::Drop);
    assert_eq!(
        rules.classify(&root.join("src").join(&temp_name)),
        Verdict::Drop
    );
    assert_eq!(rules.classify(&root.join("src/page.html")), Verdict::Track);
}

#[test]
fn rule_file_is_recognised_and_missing_gitignore_falls_back_to_fixed_dirs() {
    let dir = tempfile::tempdir().unwrap();
    let rules = IgnoreRules::load(dir.path());
    assert!(rules.is_rule_file(&dir.path().join(".gitignore")));
    assert_eq!(rules.classify(&dir.path().join("a.log")), Verdict::Track);
    assert_eq!(
        rules.classify(&dir.path().join("node_modules/x")),
        Verdict::Drop
    );
}

#[test]
fn batch_merges_events_into_parent_dirs_and_removed_paths() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    let created = root.join("src/new.rs");
    std::fs::write(&created, "x").unwrap();
    let gone = root.join("src/old.rs");
    batch.absorb(
        &rules,
        &event(EventKind::Create(CreateKind::File), &created),
        now,
    );
    batch.absorb(
        &rules,
        &event(EventKind::Remove(RemoveKind::File), &gone),
        now,
    );
    batch.absorb(
        &rules,
        &event(EventKind::Modify(ModifyKind::Name(RenameMode::From)), &gone),
        now,
    );
    let payload = batch.take("R").unwrap();
    assert_eq!(payload.root, "R");
    assert_eq!(payload.dirs, vec![text(&root.join("src"))]);
    assert_eq!(payload.removed, vec![text(&gone)]);
    assert!(payload.tracked_changed);
    assert!(!payload.overflow);
    assert!(batch.is_empty());
}

#[test]
fn content_only_changes_do_not_list_dirs_and_ignored_noise_is_empty() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    let data = EventKind::Modify(ModifyKind::Data(DataChange::Content));
    batch.absorb(
        &rules,
        &event(data, &root.join("node_modules/pkg/a.js")),
        now,
    );
    batch.absorb(&rules, &event(data, &root.join("debug.log")), now);
    assert!(batch.take("R").is_none());
    batch.absorb(&rules, &event(data, &root.join("src/lib.rs")), now);
    let payload = batch.take("R").unwrap();
    assert!(payload.dirs.is_empty());
    assert!(payload.tracked_changed);
}

#[test]
fn debounce_waits_for_quiet_but_caps_latency() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let start = Instant::now();
    assert!(batch.wait_for(start).is_none());
    let kind = EventKind::Create(CreateKind::File);
    batch.absorb(&rules, &event(kind, &root.join("src/a")), start);
    assert!(!batch.due(start + Duration::from_millis(100)));
    assert!(batch.due(start + Duration::from_millis(200)));
    // 持续有事件时不等静默，攒满最长延迟也出批。
    for step in 1..=5 {
        batch.absorb(
            &rules,
            &event(kind, &root.join("src/b")),
            start + Duration::from_millis(step * 100),
        );
    }
    assert!(!batch.due(start + Duration::from_millis(550)));
    assert!(batch.due(start + Duration::from_millis(600)));
    assert_eq!(
        batch.wait_for(start + Duration::from_millis(500)),
        Some(Duration::from_millis(100))
    );
}

#[test]
fn too_many_dirs_or_rescan_turn_into_overflow() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let now = Instant::now();
    for name in ["a", "b", "c", "d"] {
        let path = root.join("src").join(name).join("f");
        batch.absorb(
            &rules,
            &event(EventKind::Create(CreateKind::File), &path),
            now,
        );
    }
    let payload = batch.take("R").unwrap();
    assert!(payload.overflow);
    assert!(payload.dirs.is_empty() && payload.removed.is_empty());

    let rescan = Event::new(EventKind::Other).set_flag(Flag::Rescan);
    batch.absorb(&rules, &rescan, now);
    assert!(batch.take("R").unwrap().overflow);
}

#[test]
fn gitignore_change_asks_for_rule_reload() {
    let (_dir, root) = project();
    let rules = IgnoreRules::load(&root);
    let mut batch = Batch::new(TIMING);
    let modify = EventKind::Modify(ModifyKind::Data(DataChange::Content));
    let absorbed = batch.absorb(
        &rules,
        &event(modify, &root.join(".gitignore")),
        Instant::now(),
    );
    assert!(absorbed.rules_changed);
}

fn collecting_sink() -> (Sink, Arc<Mutex<Vec<FsWatchChangedPayload>>>) {
    let store = Arc::new(Mutex::new(Vec::new()));
    let writer = Arc::clone(&store);
    let sink: Sink = Arc::new(move |payload| writer.lock().unwrap().push(payload));
    (sink, store)
}

#[test]
fn worker_flushes_pending_batch_and_stops_on_watch_error() {
    let (_dir, root) = project();
    let (tx, rx) = mpsc::channel();
    let (sink, store) = collecting_sink();
    let created = root.join("src/x.rs");
    std::fs::write(&created, "x").unwrap();
    tx.send(Ok(event(EventKind::Create(CreateKind::File), &created)))
        .unwrap();
    tx.send(Err(notify::Error::generic("handle limit")))
        .unwrap();
    run_loop(&root, "R", &rx, &sink, TIMING);
    let sent = store.lock().unwrap();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].stopped);
    assert_eq!(sent[0].dirs, vec![text(&root.join("src"))]);
}

#[test]
fn worker_exits_quietly_when_handle_is_dropped() {
    let (_dir, root) = project();
    let (tx, rx) = mpsc::channel::<notify::Result<Event>>();
    let (sink, store) = collecting_sink();
    drop(tx);
    run_loop(&root, "R", &rx, &sink, TIMING);
    assert!(store.lock().unwrap().is_empty());
}

#[test]
fn spawn_on_missing_root_degrades_with_error() {
    let (sink, _store) = collecting_sink();
    let missing = std::env::temp_dir().join("stabledge-fs-watch-missing-root");
    assert!(super::worker::spawn(&missing, text(&missing), sink).is_err());
}

#[test]
fn kill_switch_and_env_disable_watching() {
    assert!(super::host_enabled_with(true, None));
    assert!(super::host_enabled_with(true, Some("0")));
    assert!(!super::host_enabled_with(true, Some(super::DISABLE_ENV_ON)));
    assert!(!super::host_enabled_with(false, None));
}
