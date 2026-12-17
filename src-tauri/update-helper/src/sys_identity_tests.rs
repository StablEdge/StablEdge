//! 真换文件访问的身份以后，内核怎么判权限。假的那一半（什么时候换、换成谁、没换成怎么办）
//! 在 staging_tests.rs。
//!
//! 身份是按线程算的，每条用例在自己的线程里跑，互不影响。换过去以后先换回来再下断言：断言
//! 失败时不会带着别人的身份去删临时目录。
//!
//! 最后两条各只在一种身份下有内容：以 root 跑时测「换成别人以后真的按别人判」，以普通用户跑时
//! 测「换不成别人」；另一种身份下那一条直接通过。**两种身份都跑到才算测全。**

use std::io::ErrorKind;

use super::*;
use crate::identity::effective_uid;
use crate::test_support::TempDir;

const OWNER_ONLY_FILE_MODE: u32 = 0o600;
const WORLD_READABLE_FILE_MODE: u32 = 0o644;
const WORLD_ENTERABLE_DIR_MODE: u32 = 0o755;
const CONTENT: &[u8] = b"x";
/// 内核把它当「不改，只问现在是谁」的那个 uid。
const NO_CHANGE_UID: u32 = u32::MAX;

fn someone_else() -> u32 {
    effective_uid().wrapping_add(1)
}

fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("改不了权限");
}

/// 开得了返回 `None`，开不了返回是哪一种错。
fn open_error(path: &Path) -> Option<ErrorKind> {
    File::open(path).err().map(|error| error.kind())
}

fn assert_still_myself(dir: &TempDir) {
    std::fs::write(dir.path().join("still-me"), CONTENT).expect("身份不应当变");
}

#[test]
fn own_identity_can_always_be_taken() {
    assert!(RealSystem.set_file_identity(effective_uid()));
}

#[test]
fn the_uid_the_kernel_treats_as_no_change_is_refused_and_changes_nothing() {
    // PKEXEC_UID 写成 4294967295 时会走到这里：换不成，上一层按「系统状态不对」拒绝。
    let dir = TempDir::new();
    assert!(!RealSystem.set_file_identity(NO_CHANGE_UID));
    assert_still_myself(&dir);
}

#[test]
fn ordinary_user_cannot_take_someone_elses_identity() {
    if effective_uid() == ROOT_UID {
        return;
    }
    let dir = TempDir::new();
    assert!(!RealSystem.set_file_identity(someone_else()));
    assert_still_myself(&dir);
}

#[test]
fn root_as_someone_else_is_held_to_that_users_permissions_until_it_switches_back() {
    if effective_uid() != ROOT_UID {
        return;
    }
    let dir = TempDir::new();
    set_mode(dir.path(), WORLD_ENTERABLE_DIR_MODE);
    // 两个都归 root：一个只有 root 能读，一个谁都能读。
    let private = dir.path().join("private");
    let public = dir.path().join("public");
    for (path, mode) in [
        (&private, OWNER_ONLY_FILE_MODE),
        (&public, WORLD_READABLE_FILE_MODE),
    ] {
        std::fs::write(path, CONTENT).expect("建不了文件");
        set_mode(path, mode);
    }

    let switched = RealSystem.set_file_identity(someone_else());
    let private_as_other = open_error(&private);
    let public_as_other = open_error(&public);
    let restored = RealSystem.set_file_identity(ROOT_UID);
    let private_as_root = open_error(&private);

    assert!(switched, "root 应当换得成");
    assert!(restored, "应当换得回");
    // 换过去以后 root 的「无视文件权限」不管用了；不是什么都开不了，谁都能读的照样开。
    assert_eq!(private_as_other, Some(ErrorKind::PermissionDenied));
    assert_eq!(public_as_other, None);
    assert_eq!(private_as_root, None);
}
