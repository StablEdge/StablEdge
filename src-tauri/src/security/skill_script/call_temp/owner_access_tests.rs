//! 「删目录时脚本可能还在跑」的几种换法：换掉的那一步用 `restore_with` 的回调放在「列出名字」
//! 和「打开」之间，和真脚本抢到时间差时的效果一样。树外目录的权限位一律不得变。

use super::*;
use std::fs;
use std::os::unix::fs::symlink;

/// 谁都进不去、读不了、写不了。
const NO_ACCESS_MODE: u32 = 0o000;
/// 树外目录的权限：属主没有写权限。被跟着链接改到的话会变成 0700。
const OUTSIDE_MODE: u32 = 0o500;
const PERMISSION_BITS: u32 = 0o7777;

fn set_mode(path: &Path, mode: u32) {
    fs::set_permissions(path, Permissions::from_mode(mode)).expect("chmod");
}

fn mode_of(path: &Path) -> u32 {
    let meta = fs::symlink_metadata(path).expect("lstat");
    meta.permissions().mode() & PERMISSION_BITS
}

/// 跟着符号链接走到底的路径：用来证明「按路径走会到树外」这个前提在用例里确实成立。
fn resolved(path: &Path) -> PathBuf {
    fs::canonicalize(path).expect("canonicalize")
}

/// 一棵待处理的树和树外的一个目录，都在同一个临时目录下。
struct Scene {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    outside: PathBuf,
}

impl Scene {
    fn new() -> Self {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path().join("call");
        let outside = tmp.path().join("outside");
        fs::create_dir(&root).expect("create root");
        fs::create_dir(&outside).expect("create outside");
        Self {
            _tmp: tmp,
            root,
            outside,
        }
    }
}

#[test]
fn locked_down_directories_get_owner_access_back_at_every_level() {
    let scene = Scene::new();
    let locked = scene.root.join("locked");
    let inner = locked.join("inner");
    fs::create_dir_all(&inner).expect("create tree");
    fs::write(inner.join("file"), b"x").expect("write file");
    set_mode(&inner, NO_ACCESS_MODE);
    set_mode(&locked, NO_ACCESS_MODE);

    restore_owner_access(&scene.root);

    assert_eq!(mode_of(&locked), PRIVATE_DIR_MODE);
    assert_eq!(mode_of(&inner), PRIVATE_DIR_MODE);
    fs::remove_dir_all(&scene.root).expect("删得掉");
}

#[test]
fn a_link_that_was_there_from_the_start_is_left_alone() {
    let scene = Scene::new();
    set_mode(&scene.outside, OUTSIDE_MODE);
    symlink(&scene.outside, scene.root.join("link")).expect("symlink");

    restore_owner_access(&scene.root);

    assert_eq!(mode_of(&scene.outside), OUTSIDE_MODE);
}

#[test]
fn the_call_directory_itself_being_a_link_is_not_followed() {
    let scene = Scene::new();
    set_mode(&scene.outside, OUTSIDE_MODE);
    let link = scene.root.join("link");
    symlink(&scene.outside, &link).expect("symlink");

    restore_owner_access(&link);

    assert_eq!(mode_of(&scene.outside), OUTSIDE_MODE);
}

#[test]
fn a_subdirectory_swapped_for_a_link_before_it_is_opened_is_not_followed() {
    let scene = Scene::new();
    set_mode(&scene.outside, OUTSIDE_MODE);
    let victim = scene.root.join("victim");
    fs::create_dir(&victim).expect("create victim");
    set_mode(&victim, NO_ACCESS_MODE);

    let mut swapped = false;
    restore_with(&scene.root, &mut |name| {
        if name == "victim" {
            fs::remove_dir(&victim).expect("remove victim");
            symlink(&scene.outside, &victim).expect("symlink");
            swapped = true;
        }
    });

    assert!(swapped, "回调没有在打开 victim 之前被调用");
    // 对照：这时按路径走，victim 到的是树外那个目录。
    assert_eq!(resolved(&victim), resolved(&scene.outside));
    assert_eq!(mode_of(&scene.outside), OUTSIDE_MODE);
}

#[test]
fn a_parent_swapped_for_a_link_does_not_lead_outside() {
    // 树里是 call/parent/child；树外也有一个 outside/child。列出 child 之后把 parent 挪走、原处
    // 换成指向 outside 的链接：按路径走的话，`call/parent/child` 这时指的是 outside/child。
    let scene = Scene::new();
    let parent = scene.root.join("parent");
    let moved = scene.root.join("parent-moved");
    fs::create_dir_all(parent.join("child")).expect("create tree");
    set_mode(&parent.join("child"), NO_ACCESS_MODE);
    let outside_child = scene.outside.join("child");
    fs::create_dir(&outside_child).expect("create outside child");
    set_mode(&outside_child, OUTSIDE_MODE);

    let mut swapped = false;
    restore_with(&scene.root, &mut |name| {
        // `parent-moved` 是换完以后才出现的名字，轮到它时不再换。
        if name == "child" && !swapped {
            fs::rename(&parent, &moved).expect("move parent away");
            symlink(&scene.outside, &parent).expect("symlink");
            swapped = true;
        }
    });

    assert!(swapped, "回调没有在打开 child 之前被调用");
    // 对照：这时按路径走，`call/parent/child` 到的是树外的 child。
    assert_eq!(resolved(&parent.join("child")), resolved(&outside_child));
    assert_eq!(mode_of(&outside_child), OUTSIDE_MODE);
    // 原来那个 child 跟着 parent 被挪走了，改到的是它。
    assert_eq!(mode_of(&moved.join("child")), PRIVATE_DIR_MODE);
}

#[test]
fn levels_beyond_the_limit_are_skipped() {
    let scene = Scene::new();
    let mut deepest = scene.root.clone();
    // 调用目录自己占一层，所以第 MAX_OPEN_LEVELS 个子目录正好在限度之外。
    for _ in 0..MAX_OPEN_LEVELS {
        deepest.push("d");
    }
    fs::create_dir_all(&deepest).expect("create deep tree");
    let last_inside = deepest.parent().expect("parent").to_path_buf();
    set_mode(&deepest, NO_ACCESS_MODE);
    set_mode(&last_inside, NO_ACCESS_MODE);

    restore_owner_access(&scene.root);

    assert_eq!(mode_of(&last_inside), PRIVATE_DIR_MODE);
    assert_eq!(mode_of(&deepest), NO_ACCESS_MODE, "限度之外的不处理");
    // 让临时目录收得掉。
    set_mode(&deepest, PRIVATE_DIR_MODE);
}
