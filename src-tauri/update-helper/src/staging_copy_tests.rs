//! 第 4 步的后半：把核对过的文件拷进管理员目录。辅助函数在 staging_tests.rs。

use super::tests::{assert_outcome, me, mode_of, open, write_file, CONTENT};
use super::*;
use crate::test_support::{layout_under, FakeSystem, TempDir};

fn staged_copy(root: &TempDir, system: &FakeSystem, content: &[u8]) -> Result<Staged, Failure> {
    let layout = layout_under(root.path());
    prepare_admin_dirs(&layout)?;
    let path = write_file(root, "update.deb", content);
    let (file, size) = open(&path, me(), u64::MAX)?;
    copy_into_admin_dir(system, &layout, file, size)
}

#[test]
fn copy_lands_in_a_private_dir_under_the_update_dir() {
    let root = TempDir::new();
    let system = FakeSystem::new();
    let staged = staged_copy(&root, &system, CONTENT).expect("应当拷得进去");
    let layout = layout_under(root.path());
    assert_eq!(
        staged.dir().parent(),
        Some(layout.admin_update_dir.as_path())
    );
    assert_eq!(mode_of(staged.dir()), DIR_MODE);
    assert_eq!(staged.package(), staged.dir().join(STAGED_NAME));
    assert_eq!(mode_of(staged.package()), FILE_MODE);
    assert_eq!(
        std::fs::read(staged.package()).expect("读不了拷贝"),
        CONTENT
    );
}

#[test]
fn copy_is_unaffected_when_the_callers_file_is_replaced_afterwards() {
    let root = TempDir::new();
    let system = FakeSystem::new();
    let staged = staged_copy(&root, &system, CONTENT).expect("应当拷得进去");
    std::fs::write(root.path().join("update.deb"), b"swapped").expect("改不了原文件");
    assert_eq!(
        std::fs::read(staged.package()).expect("读不了拷贝"),
        CONTENT
    );
}

#[test]
fn only_the_checked_size_is_copied_when_the_file_grows() {
    let root = TempDir::new();
    let layout = layout_under(root.path());
    prepare_admin_dirs(&layout).expect("应当建得出");
    let path = write_file(&root, "update.deb", CONTENT);
    let (file, size) = open(&path, me(), u64::MAX).expect("应当通过");
    // 核对之后调用方又往后面追加了内容。
    let mut grown = CONTENT.to_vec();
    grown.extend_from_slice(b"-appended");
    std::fs::write(&path, &grown).expect("改不了原文件");
    let staged =
        copy_into_admin_dir(&FakeSystem::new(), &layout, file, size).expect("应当拷得进去");
    assert_eq!(
        std::fs::read(staged.package()).expect("读不了拷贝"),
        CONTENT
    );
}

#[test]
fn file_that_shrinks_before_the_copy_is_rejected_and_nothing_is_left() {
    let root = TempDir::new();
    let layout = layout_under(root.path());
    prepare_admin_dirs(&layout).expect("应当建得出");
    let path = write_file(&root, "update.deb", CONTENT);
    let (file, size) = open(&path, me(), u64::MAX).expect("应当通过");
    std::fs::write(&path, b"01").expect("改不了原文件");
    let result = copy_into_admin_dir(&FakeSystem::new(), &layout, file, size);
    assert_outcome(result, Outcome::BadRequest);
    let left = std::fs::read_dir(&layout.admin_update_dir)
        .expect("读不了目录")
        .count();
    assert_eq!(left, 0);
}

#[test]
fn copy_needs_room_for_the_package_plus_the_margin() {
    let root = TempDir::new();
    let system = FakeSystem::new();
    let needed = CONTENT.len() as u64 + DISK_MARGIN_BYTES;
    system.free.set(Some(needed - 1));
    assert_outcome(staged_copy(&root, &system, CONTENT), Outcome::NoSpace);

    let other_root = TempDir::new();
    system.free.set(Some(needed));
    staged_copy(&other_root, &system, CONTENT).expect("正好够应当通过");
}

#[test]
fn unknown_free_space_is_a_system_problem() {
    let root = TempDir::new();
    let system = FakeSystem::new();
    system.free.set(None);
    assert_outcome(
        staged_copy(&root, &system, CONTENT),
        Outcome::BadSystemState,
    );
}

#[test]
fn dropping_the_staged_copy_removes_its_dir_and_rename_keeps_it_inside() {
    let root = TempDir::new();
    let system = FakeSystem::new();
    let mut staged = staged_copy(&root, &system, CONTENT).expect("应当拷得进去");
    let dir = staged.dir().to_path_buf();
    staged.rename_package("package.deb").expect("应当改得了名");
    assert_eq!(staged.package(), dir.join("package.deb"));
    assert!(!dir.join(STAGED_NAME).exists());
    assert_eq!(
        std::fs::read(staged.package()).expect("读不了拷贝"),
        CONTENT
    );
    drop(staged);
    assert!(!dir.exists());
}
