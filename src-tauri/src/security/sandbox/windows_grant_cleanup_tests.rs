//! 持久授权清理的落盘用例（临时目录 + 假 SID；删 profile 对不存在的名字只记日志）。

use super::*;
use crate::security::sandbox::windows_acl_deny::test_support::{
    images, walk as all_paths, warm_up, DIRECTORY_READ_WRITE, SID,
};
use crate::security::sandbox::windows_acl_image::write_aces;
use crate::security::sandbox::windows_grant_ace::ace_sid;
use crate::security::sandbox::windows_grant_store::GrantState;
use crate::security::sandbox::windows_identity::FileIdentity;
use std::fs;
use std::sync::atomic::Ordering;

/// 测试用 profile 名：只需格式合法，系统里没有这个 profile。
const PROFILE: &str = "stabledge.skill-script.00000000000000000000000000000000";
/// 半铺用例：处理这么多个对象后取消（根 + 一个后代），模拟用户停止或进程被杀。
const STOP_AFTER: u64 = 2;

struct Rig {
    tmp: tempfile::TempDir,
    context: DetachContext,
    store: GrantStore,
}

fn rig() -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    let context = DetachContext::new(tmp.path().join("journal"), write_aces);
    let store = GrantStore::new(context.grants_dir().to_path_buf());
    Rig {
        tmp,
        context,
        store,
    }
}

/// 建一个工作区、铺好授权并登记为完成；返回规范化路径与身份。
fn granted_workspace(r: &Rig, name: &str) -> (PathBuf, Option<FileIdentity>) {
    let (workspace, identity, record) = prepare_workspace(r, name, None);
    r.store
        .store(&digest_of(&workspace), &record.completed())
        .unwrap();
    (workspace, identity)
}

/// 和生产同序：先以 `Pending` 登记，再铺到一半被取消；确认确实是半铺（根上有、有对象没有）。
fn half_granted_workspace(r: &Rig, name: &str) -> PathBuf {
    let (workspace, _, _) = prepare_workspace(r, name, Some(STOP_AFTER));
    let record = r.store.load(&digest_of(&workspace)).unwrap();
    assert_eq!(record.state, GrantState::Pending);
    let marked: Vec<bool> = ungranted_images(&workspace)
        .iter()
        .map(|(_, image)| has_sid(image))
        .collect();
    assert!(marked.iter().any(|m| *m), "根上应已铺上");
    assert!(marked.iter().any(|m| !*m), "应有还没铺到的对象");
    workspace
}

/// 建工作区并以 `Pending` 登记后铺授权；`stop_after` 为 `Some` 时处理这么多个对象后取消。
fn prepare_workspace(
    r: &Rig,
    name: &str,
    stop_after: Option<u64>,
) -> (PathBuf, Option<FileIdentity>, GrantRecord) {
    let base = r.tmp.path().canonicalize().unwrap();
    let workspace = base.join(name);
    for dir in ["sub", "sub2"] {
        fs::create_dir_all(workspace.join(dir)).unwrap();
        fs::write(workspace.join(dir).join("f.txt"), b"f").unwrap();
    }
    fs::write(workspace.join("top.txt"), b"t").unwrap();
    warm_up(&base);
    let identity = file_identity(&workspace).ok();
    let record = GrantRecord::new(
        workspace.clone(),
        PROFILE.into(),
        SID.into(),
        DIRECTORY_READ_WRITE,
        identity,
    );
    r.store.store(&digest_of(&workspace), &record).unwrap();
    let sid = sid_bytes(SID).unwrap();
    let processed = AtomicU64::new(0);
    let seen = AtomicU64::new(0);
    let stop = || stop_after.is_some_and(|limit| seen.fetch_add(1, Ordering::Relaxed) >= limit);
    let report = walk(&Walk {
        root: &workspace,
        mode: WalkMode::Grant {
            mask: DIRECTORY_READ_WRITE,
        },
        sids: &[sid],
        exclude: &[],
        locked: &[],
        processed: &processed,
        should_stop: &stop,
    });
    assert_eq!(report.failure_count, 0);
    assert_eq!(report.cancelled, stop_after.is_some());
    (workspace, identity, record)
}

fn digest_of(workspace: &Path) -> String {
    WorkspaceIdentity::from_canonical(workspace.to_path_buf()).digest
}

fn has_sid(image: &crate::security::sandbox::windows_acl_image::DaclImage) -> bool {
    let sid = sid_bytes(SID).unwrap();
    image
        .aces
        .iter()
        .any(|ace| ace_sid(ace) == Some(sid.as_slice()))
}

fn assert_clean(path: &Path) {
    for (object, image) in ungranted_images(path) {
        assert!(!has_sid(&image), "仍有本 SID 的 ACE：{}", object.display());
    }
}

fn ungranted_images(
    path: &Path,
) -> Vec<(
    PathBuf,
    crate::security::sandbox::windows_acl_image::DaclImage,
)> {
    images(&all_paths(path))
}

#[test]
fn startup_cleanup_keeps_in_place_workspaces_and_revokes_moved_ones() {
    let r = rig();
    let (kept, _) = granted_workspace(&r, "kept");
    let (moved, _) = granted_workspace(&r, "moved");
    let renamed = moved.with_file_name("renamed");
    fs::rename(&moved, &renamed).unwrap();
    let outcome = cleanup_orphans(&r.context);
    assert_eq!(
        outcome,
        GrantCleanup {
            revoked: 1,
            failed: 0
        }
    );
    assert_eq!(r.store.entries().len(), 1, "原地的工作区登记保留");
    let sid = sid_bytes(SID).unwrap();
    for (path, image) in ungranted_images(&renamed) {
        let leftover = image.aces.iter().any(|ace| {
            crate::security::sandbox::windows_grant_ace::ace_sid(ace) == Some(sid.as_slice())
        });
        assert!(
            !leftover,
            "改名后的目录应已按文件身份撤干净：{}",
            path.display()
        );
    }
    let summary = revoke_workspace(&r.context, &kept);
    assert_eq!(
        summary,
        GrantCleanup {
            revoked: 1,
            failed: 0
        }
    );
    assert!(r.store.entries().is_empty());
}

#[test]
fn deleted_workspace_record_is_dropped_and_uninstall_cleans_everything() {
    let r = rig();
    let (gone, _) = granted_workspace(&r, "gone");
    let (live, _) = granted_workspace(&r, "live");
    fs::remove_dir_all(&gone).unwrap();
    let outcome = cleanup_all(&r.context);
    assert_eq!(
        outcome,
        GrantCleanup {
            revoked: 2,
            failed: 0
        }
    );
    assert!(r.store.entries().is_empty());
    let sid = sid_bytes(SID).unwrap();
    for (_, image) in ungranted_images(&live) {
        assert!(!image.aces.iter().any(|ace| {
            crate::security::sandbox::windows_grant_ace::ace_sid(ace) == Some(sid.as_slice())
        }));
    }
}

// ---- Pending（铺到一半）：四处清理都按登记整树撤，不因为没铺完就跳过 ----

const DONE: GrantCleanup = GrantCleanup {
    revoked: 1,
    failed: 0,
};

#[test]
fn removing_a_pending_workspace_revokes_the_half_granted_part() {
    let r = rig();
    let workspace = half_granted_workspace(&r, "pending");
    assert_eq!(revoke_workspace(&r.context, &workspace), DONE);
    assert_clean(&workspace);
    assert!(r.store.entries().is_empty());
}

#[test]
fn pending_workspace_renamed_or_moved_on_the_same_volume_is_revoked_at_startup() {
    let r = rig();
    let renamed_from = half_granted_workspace(&r, "rename-me");
    let moved_from = half_granted_workspace(&r, "move-me");
    let renamed = renamed_from.with_file_name("renamed");
    fs::rename(&renamed_from, &renamed).unwrap();
    let elsewhere = r.tmp.path().canonicalize().unwrap().join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    let moved = elsewhere.join("moved");
    fs::rename(&moved_from, &moved).unwrap();
    assert_eq!(
        cleanup_orphans(&r.context),
        GrantCleanup {
            revoked: 2,
            failed: 0
        }
    );
    assert_clean(&renamed);
    assert_clean(&moved);
    assert!(r.store.entries().is_empty());
}

#[test]
fn uninstall_revokes_pending_records() {
    let r = rig();
    let workspace = half_granted_workspace(&r, "pending");
    assert_eq!(cleanup_all(&r.context), DONE);
    assert_clean(&workspace);
    assert!(r.store.entries().is_empty());
}

/// `--cleanup-sandbox-grants` 的入口（`uninstall.rs` 只多了取系统数据根这一步）。
#[test]
fn cleanup_sandbox_grants_entry_revokes_pending_records() {
    let r = rig();
    let workspace = half_granted_workspace(&r, "pending");
    let data_root = r.tmp.path().join("journal");
    assert_eq!(
        crate::security::sandbox::cleanup_sandbox_grants(&data_root),
        (1, 0)
    );
    assert_clean(&workspace);
    assert!(r.store.entries().is_empty());
}

/// 启动只清孤儿，不续铺：原地的 Pending 工作区 ACL 一字节不变、登记仍是 Pending、没有起任务。
#[test]
fn startup_does_not_resume_a_pending_grant() {
    let r = rig();
    let workspace = half_granted_workspace(&r, "pending");
    let before = ungranted_images(&workspace);
    assert_eq!(cleanup_orphans(&r.context), GrantCleanup::default());
    let digest = digest_of(&workspace);
    assert!(
        cancel_and_wait(&digest, Duration::ZERO),
        "启动后不应有铺授权任务"
    );
    assert_eq!(ungranted_images(&workspace), before);
    assert_eq!(r.store.load(&digest).unwrap().state, GrantState::Pending);
    assert_eq!(revoke_workspace(&r.context, &workspace), DONE);
}
