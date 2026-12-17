//! 登记表：上限、降级、去重、替换（暂停 / 恢复）与总开关关闭不启动。

use std::cell::RefCell;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use super::registry::{Limits, Registry, Spawner};
use super::worker::WatchHandle;

#[derive(Default)]
struct FakeSpawner {
    spawned: RefCell<Vec<String>>,
    failing: Vec<String>,
    dead_flags: RefCell<Vec<(String, Arc<AtomicBool>)>>,
}

impl Spawner for FakeSpawner {
    fn spawn(&self, _label: &str, root: &str) -> Result<WatchHandle, String> {
        if self.failing.iter().any(|failing| failing == root) {
            return Err("too many open files".into());
        }
        self.spawned.borrow_mut().push(root.to_string());
        let dead = Arc::new(AtomicBool::new(false));
        self.dead_flags
            .borrow_mut()
            .push((root.to_string(), Arc::clone(&dead)));
        Ok(WatchHandle::detached(dead))
    }
}

const LIMITS: Limits = Limits {
    per_window: 2,
    total: 3,
};

fn roots(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

#[test]
fn per_window_and_total_limits_skip_extra_roots() {
    let spawner = FakeSpawner::default();
    let mut registry = Registry::default();
    let status = registry.replace("main", roots(&["/a", "/b", "/c"]), LIMITS, &spawner);
    assert_eq!(status.watching, roots(&["/a", "/b"]));
    assert_eq!(status.skipped, roots(&["/c"]));
    let other = registry.replace("ws-1", roots(&["/d", "/e"]), LIMITS, &spawner);
    assert_eq!(other.watching, roots(&["/d"]));
    assert_eq!(other.skipped, roots(&["/e"]));
}

#[test]
fn spawn_failure_degrades_to_skipped_without_panicking() {
    let spawner = FakeSpawner {
        failing: roots(&["/broken"]),
        ..FakeSpawner::default()
    };
    let mut registry = Registry::default();
    let status = registry.replace("main", roots(&["/broken", "/ok"]), LIMITS, &spawner);
    assert_eq!(status.watching, roots(&["/ok"]));
    assert_eq!(status.skipped, roots(&["/broken"]));
}

#[test]
fn replacing_keeps_live_roots_and_releases_the_rest() {
    let spawner = FakeSpawner::default();
    let mut registry = Registry::default();
    registry.replace("main", roots(&["/a", "/b"]), LIMITS, &spawner);
    // 切到别的工作区：旧根释放（暂停），新根建立。
    registry.replace("main", roots(&["/b", "/c"]), LIMITS, &spawner);
    assert_eq!(*spawner.spawned.borrow(), roots(&["/a", "/b", "/c"]));
    let mut watching = registry.watching("main");
    watching.sort();
    assert_eq!(watching, roots(&["/b", "/c"]));
    // 切走到不需要监听的状态：空列表即停止。
    registry.replace("main", Vec::new(), LIMITS, &spawner);
    assert!(registry.watching("main").is_empty());
}

#[test]
fn dead_watchers_are_pruned_and_respawned_on_return() {
    let spawner = FakeSpawner::default();
    let mut registry = Registry::default();
    registry.replace("main", roots(&["/a"]), LIMITS, &spawner);
    let flag = Arc::clone(&spawner.dead_flags.borrow()[0].1);
    flag.store(true, std::sync::atomic::Ordering::Release);
    registry.prune_dead();
    assert!(registry.watching("main").is_empty());
    registry.replace("main", roots(&["/a"]), LIMITS, &spawner);
    assert_eq!(spawner.spawned.borrow().len(), 2);
}

#[test]
fn nested_and_duplicate_roots_are_watched_once() {
    let spawner = FakeSpawner::default();
    let mut registry = Registry::default();
    let status = registry.replace(
        "main",
        roots(&["/ws/app", "/ws", "/ws", "", "/ws/app/sub"]),
        LIMITS,
        &spawner,
    );
    assert_eq!(status.watching, roots(&["/ws"]));
}

#[test]
fn forget_window_releases_everything() {
    let spawner = FakeSpawner::default();
    let mut registry = Registry::default();
    registry.replace("main", roots(&["/a"]), LIMITS, &spawner);
    assert!(registry.forget("main"));
    assert!(!registry.forget("main"));
}

#[test]
fn disabled_switch_never_spawns_and_releases_existing() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_string_lossy().into_owned();
    let allowed = vec![PathBuf::from(&root)];
    let spawner = FakeSpawner::default();
    let label = "fs-watch-test-disabled";
    let on = super::track_with(label, vec![root.clone()], &allowed, true, &spawner);
    assert!(on.enabled);
    assert_eq!(on.watching, vec![root.clone()]);
    let off = super::track_with(label, vec![root.clone()], &allowed, false, &spawner);
    assert!(!off.enabled);
    assert!(off.watching.is_empty());
    assert_eq!(spawner.spawned.borrow().len(), 1);
    assert!(super::watching_for_test(label).is_empty());
}

#[test]
fn roots_outside_the_workspace_boundary_are_not_watched() {
    let workspace = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let allowed = vec![workspace.path().to_path_buf()];
    let spawner = FakeSpawner::default();
    let inside = workspace.path().to_string_lossy().into_owned();
    let stray = outside.path().to_string_lossy().into_owned();
    let label = "fs-watch-test-boundary";
    let status = super::track_with(
        label,
        vec![inside.clone(), stray.clone(), "relative/dir".into()],
        &allowed,
        true,
        &spawner,
    );
    assert_eq!(status.watching, vec![inside]);
    assert!(status.skipped.contains(&stray));
    super::forget_window(label);
}
