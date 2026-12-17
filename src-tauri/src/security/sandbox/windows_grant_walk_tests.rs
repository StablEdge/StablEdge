//! 持久授权遍历的真机用例（只动临时目录，不起 AppContainer、不需要管理员）。

use super::*;
use crate::security::sandbox::windows_acl_deny::test_support::{
    images, protected, walk as all_paths, warm_up, DIRECTORY_READ_WRITE, SID, SID_B,
};
use crate::security::sandbox::windows_acl_edit::sid_bytes;
use crate::security::sandbox::windows_acl_image::{detached_aces, write_aces, Inheritance};
use crate::security::sandbox::windows_grant_ace::{
    ace_flags, ace_mask, ace_sid, descendant_flags, ROOT_FLAGS,
};
use std::fs;
use std::sync::atomic::AtomicBool;

/// 取消用例：处理这么多个对象后喊停。
const STOP_AFTER: u64 = 3;

struct Tree {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    user_protected: PathBuf,
    outside: PathBuf,
}

/// root/{a/b/f.txt, c.txt, locked/inner.txt(用户断开继承), link -> outside(联接)}。
fn tree() -> Tree {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let root = base.join("root");
    let outside = base.join("outside");
    let user_protected = root.join("locked");
    for dir in [&root.join("a").join("b"), &user_protected, &outside] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(root.join("a").join("b").join("f.txt"), b"f").unwrap();
    fs::write(root.join("c.txt"), b"c").unwrap();
    fs::write(user_protected.join("inner.txt"), b"i").unwrap();
    fs::write(outside.join("o.txt"), b"o").unwrap();
    warm_up(&base);
    let image = read_image(&user_protected).unwrap();
    let (own, _) = detached_aces(&image);
    write_aces(&user_protected, image.revision, &own, Inheritance::Detached).unwrap();
    let link = root.join("link");
    let status = std::process::Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(&link)
        .arg(&outside)
        .output()
        .unwrap();
    assert!(status.status.success(), "mklink /J failed");
    Tree {
        _tmp: tmp,
        root,
        user_protected,
        outside,
    }
}

fn walk_with(root: &Path, mode: WalkMode, sids: &[Vec<u8>], stop: &dyn Fn() -> bool) -> WalkReport {
    let processed = AtomicU64::new(0);
    run(&Walk {
        root,
        mode,
        sids,
        exclude: &[],
        locked: &[],
        processed: &processed,
        should_stop: stop,
    })
}

fn ours(path: &Path, sid: &[u8]) -> Vec<(u8, u32)> {
    read_image(path)
        .unwrap()
        .aces
        .iter()
        .filter(|ace| ace_sid(ace) == Some(sid))
        .map(|ace| (ace_flags(ace), ace_mask(ace).unwrap()))
        .collect()
}

#[test]
fn grant_marks_root_and_descendants_then_revoke_restores_bytes() {
    let t = tree();
    let sid = sid_bytes(SID).unwrap();
    let before = images(&all_paths(&t.root));
    let outside_before = images(&all_paths(&t.outside));
    let grant = WalkMode::Grant {
        mask: DIRECTORY_READ_WRITE,
    };
    let report = walk_with(&t.root, grant, std::slice::from_ref(&sid), &|| false);
    assert_eq!(report.failure_count, 0, "{:?}", report.failures);
    assert!(!report.cancelled);
    assert_eq!(
        ours(&t.root, &sid),
        vec![(ROOT_FLAGS, DIRECTORY_READ_WRITE)]
    );
    let dir = t.root.join("a").join("b");
    assert_eq!(
        ours(&dir, &sid),
        vec![(descendant_flags(true), DIRECTORY_READ_WRITE)]
    );
    let file = dir.join("f.txt");
    assert_eq!(
        ours(&file, &sid),
        vec![(descendant_flags(false), DIRECTORY_READ_WRITE)]
    );
    // 用户断开继承的子树、联接指向的目录都不碰。
    assert!(ours(&t.user_protected, &sid).is_empty());
    assert!(ours(&t.user_protected.join("inner.txt"), &sid).is_empty());
    assert!(protected(&t.user_protected));
    assert_eq!(images(&all_paths(&t.outside)), outside_before);

    // 再铺一遍只读不写。
    let again = walk_with(&t.root, grant, std::slice::from_ref(&sid), &|| false);
    assert_eq!(again.changed, 0);

    let revoked = walk_with(&t.root, WalkMode::Revoke, &[sid], &|| false);
    assert_eq!(revoked.failure_count, 0, "{:?}", revoked.failures);
    assert_eq!(images(&all_paths(&t.root)), before);
}

#[test]
fn cancelled_walk_resumes_without_rewriting_done_objects() {
    let t = tree();
    let sid = sid_bytes(SID).unwrap();
    let grant = WalkMode::Grant {
        mask: DIRECTORY_READ_WRITE,
    };
    let seen = AtomicU64::new(0);
    let stop = || seen.fetch_add(1, Ordering::Relaxed) >= STOP_AFTER;
    let first = walk_with(&t.root, grant, std::slice::from_ref(&sid), &stop);
    assert!(first.cancelled);
    assert_eq!(first.processed, STOP_AFTER);
    let resumed = walk_with(&t.root, grant, std::slice::from_ref(&sid), &|| false);
    assert!(!resumed.cancelled);
    assert!(
        resumed.changed < resumed.processed,
        "已铺过的对象续铺时不应再写"
    );
    let file = t.root.join("a").join("b").join("f.txt");
    assert_eq!(ours(&file, &sid).len(), 1);
    walk_with(&t.root, WalkMode::Revoke, &[sid], &|| false);
}

#[test]
fn strip_removes_only_inherited_allows_of_listed_sids() {
    let t = tree();
    let (sid, other) = (sid_bytes(SID).unwrap(), sid_bytes(SID_B).unwrap());
    let grant = WalkMode::Grant {
        mask: DIRECTORY_READ_WRITE,
    };
    walk_with(&t.root, grant, std::slice::from_ref(&sid), &|| false);
    walk_with(&t.root, grant, std::slice::from_ref(&other), &|| false);
    let a = t.root.join("a");
    let report = walk_with(&a, WalkMode::Strip, std::slice::from_ref(&sid), &|| false);
    assert_eq!(report.failure_count, 0, "{:?}", report.failures);
    assert!(ours(&a.join("b"), &sid).is_empty());
    assert_eq!(ours(&a.join("b"), &other).len(), 1);
    // 清不碰显式授权：根上那条还在。
    assert_eq!(ours(&t.root, &sid).len(), 1);
    let cancel = AtomicBool::new(false);
    let stop = || cancel.load(Ordering::Relaxed);
    walk_with(&t.root, WalkMode::Revoke, &[sid], &stop);
    walk_with(&t.root, WalkMode::Revoke, &[other], &stop);
}
