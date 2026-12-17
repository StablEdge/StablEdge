//! 持久授权的撤销与清理（仅 Windows）：移除工作区、启动清孤儿、卸载 `--cleanup-sandbox-grants`。
//!
//! 残留面：每个用过的工作区根上有一条固定 SID（`S-1-15-2-…`，由 profile 名派生）的显式允许，
//! 掩码为读写 + 遍历（不含 DELETE / FILE_DELETE_CHILD），带对象继承 + 容器继承；子树里每个对象有
//! 一条同 SID 的继承副本。没有任何进程以这个 SID 运行时，这些 ACE 不给任何人任何权限。
//!
//! 撤销按登记找目录：登记的路径还在且文件身份一致就撤那里；否则按文件身份（卷序列号 + 文件号，
//! 移动、改名不变）在原卷上找回新位置再撤；跨卷移动（复制 + 删除）或目录已删时找不到，ACE 要么随
//! 目录删掉了，要么跟着复制件走（复制保留 ACL 时），只能按文档里的 icacls 模板手动清。
//! 撤干净才删 profile 和登记；撤不干净保留登记，下次启动再试。

use super::windows_acl_detach::{recover_in, DetachContext};
use super::windows_acl_edit::sid_bytes;
use super::windows_grant_job::cancel_and_wait;
use super::windows_grant_store::{GrantRecord, GrantStore};
use super::windows_grant_walk::{run as walk, Walk, WalkMode};
use super::windows_identity::{comparable, file_identity, locate_by_identity, WorkspaceIdentity};
use rappct::sid::AppContainerSid;
use rappct::AppContainerProfile;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::time::Duration;

/// 撤销前等正在铺的任务停下的上限。
const CANCEL_WAIT: Duration = Duration::from_secs(60);

/// 清理结果计数（不含路径）。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct GrantCleanup {
    pub revoked: usize,
    pub failed: usize,
}

/// 登记对应的目录现在在哪：原路径且身份一致 / 按身份找回的新位置 / 找不到。
fn locate(record: &GrantRecord) -> Option<PathBuf> {
    let here = file_identity(&record.workspace).ok();
    match (record.identity, here) {
        (None, Some(_)) => Some(record.workspace.clone()),
        (Some(expected), Some(actual)) if expected == actual => Some(record.workspace.clone()),
        (Some(expected), _) => locate_by_identity(&record.workspace, expected),
        (None, None) => None,
    }
}

fn revoke_at(path: &Path, sid: &str, should_stop: &dyn Fn() -> bool) -> bool {
    let Ok(sid) = sid_bytes(sid) else {
        return false;
    };
    let processed = AtomicU64::new(0);
    let report = walk(&Walk {
        root: path,
        mode: WalkMode::Revoke,
        sids: &[sid],
        exclude: &[],
        locked: &[],
        processed: &processed,
        should_stop,
    });
    tracing::info!(
        processed = report.processed,
        changed = report.changed,
        failures = report.failure_count,
        cancelled = report.cancelled,
        "sandbox persistent grant revoked"
    );
    !report.cancelled && report.failure_count == 0
}

/// 同一路径换成了另一个目录时（铺授权任务发现），按旧身份找回原目录撤掉；找不到就算了。
pub(super) fn revoke_relocated(record: &GrantRecord, should_stop: &dyn Fn() -> bool) {
    let Some(identity) = record.identity else {
        return;
    };
    if let Some(path) = locate_by_identity(&record.workspace, identity) {
        if comparable(&path) != comparable(&record.workspace) {
            revoke_at(&path, &record.sid, should_stop);
        }
    }
}

fn delete_profile(record: &GrantRecord) {
    let profile = AppContainerProfile {
        name: record.profile_name.clone(),
        sid: AppContainerSid::from_sddl(record.sid.clone()),
    };
    if let Err(error) = profile.delete() {
        tracing::warn!(%error, "failed to delete skill sandbox profile");
    }
}

/// 撤一份登记：撤干净（或目录已找不到）才删 profile 和登记，返回是否完成。
fn revoke_record(store: &GrantStore, digest: &str, record: &GrantRecord) -> bool {
    if !cancel_and_wait(digest, CANCEL_WAIT) {
        return false;
    }
    let done = match locate(record) {
        Some(path) => revoke_at(&path, &record.sid, &|| false),
        None => true,
    };
    if done {
        delete_profile(record);
        if let Err(error) = store.remove(digest) {
            tracing::warn!(%error, "failed to remove sandbox grant record");
            return false;
        }
    }
    done
}

/// 启动清孤儿：登记的目录已不在原路径（被删、移走、改名、换成别的目录）就按身份找回撤掉。
pub(super) fn cleanup_orphans(context: &DetachContext) -> GrantCleanup {
    let store = GrantStore::new(context.grants_dir().to_path_buf());
    let mut outcome = GrantCleanup::default();
    for (digest, record) in store.entries() {
        let here = file_identity(&record.workspace).ok();
        let in_place = here.is_some() && (record.identity.is_none() || here == record.identity);
        if in_place {
            continue;
        }
        if revoke_record(&store, &digest, &record) {
            outcome.revoked += 1;
        } else {
            outcome.failed += 1;
        }
    }
    outcome
}

/// 移除工作区：取消正在铺的任务，撤掉该工作区的持久授权（阻塞，调用方放后台线程）。
pub(super) fn revoke_workspace(context: &DetachContext, workspace: &Path) -> GrantCleanup {
    let store = GrantStore::new(context.grants_dir().to_path_buf());
    let key = match WorkspaceIdentity::resolve(workspace) {
        Ok(identity) => identity.key,
        Err(_) => comparable(workspace),
    };
    let mut outcome = GrantCleanup::default();
    for (digest, record) in store.entries() {
        if comparable(&record.workspace) != key {
            continue;
        }
        if revoke_record(&store, &digest, &record) {
            outcome.revoked += 1;
        } else {
            outcome.failed += 1;
        }
    }
    outcome
}

/// 卸载：先恢复残留的断开继承，再撤全部登记。返回（撤掉数，失败数，含恢复失败）。
pub(super) fn cleanup_all(context: &DetachContext) -> GrantCleanup {
    let restore_failed = recover_in(context);
    let store = GrantStore::new(context.grants_dir().to_path_buf());
    let mut outcome = GrantCleanup {
        revoked: 0,
        failed: restore_failed,
    };
    for (digest, record) in store.entries() {
        if revoke_record(&store, &digest, &record) {
            outcome.revoked += 1;
        } else {
            outcome.failed += 1;
        }
    }
    outcome
}

#[cfg(test)]
#[path = "windows_grant_cleanup_tests.rs"]
mod tests;
