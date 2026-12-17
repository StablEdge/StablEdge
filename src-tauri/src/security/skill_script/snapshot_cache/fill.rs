//! 在某个快照名下填入快照（仅 Windows，Q-87 / Q-94）：接管磁盘上已有的冷快照，或从源目录构建。
//! 两者都须持有该名的 gate（见 `store`）。

use super::super::error::SkillScriptError;
use super::build::copy_tree_hashed;
use super::evict::{is_real_dir, remove_entry_dir, rename_with_retry};
use super::location::SnapshotAccount;
use super::lock::{lock_tree, LockError};
use super::manifest::{read_manifest, remove_manifest, write_manifest, Manifest};
use super::naming::build_dir_name;
use super::store::Store;
use super::table::Snapshot;
use std::path::Path;
use std::sync::atomic::Ordering;

/// 接管磁盘上同名快照的结果。
pub(super) enum Adopt {
    /// 清单对得上，已锁住并通过锁句柄全量校验。
    Adopted(Snapshot),
    /// 名字空着（或原有的残缺快照已删掉）：可在这个名字下构建。
    Vacant,
    /// 被另一份内容或别的账号占着：换下一个名字。
    Foreign,
}

impl Store {
    /// 磁盘上已有同名目录：先比清单（完整 dir_hash 与账号），对得上再锁、再通过锁句柄全量校验。
    /// 校验不过、或有目录没清单，就删掉它，让调用方在原名下重建。
    pub(super) fn adopt_cold(
        &self,
        cache_root: &Path,
        name: &str,
        expected: &str,
        account: Option<&SnapshotAccount>,
    ) -> Result<Adopt, SkillScriptError> {
        let dir = cache_root.join(name);
        if std::fs::symlink_metadata(&dir).is_err() {
            // 没有目录：构建中途崩溃可能留下孤立清单，一并清掉。
            remove_manifest(cache_root, name).map_err(|_| SkillScriptError::Execution)?;
            return Ok(Adopt::Vacant);
        }
        if !is_real_dir(&dir) {
            tracing::warn!("skill snapshot slot is not a real directory");
            return Err(SkillScriptError::Execution);
        }
        match read_manifest(cache_root, name) {
            Some(manifest) if !manifest.matches(expected, account) => return Ok(Adopt::Foreign),
            Some(_) => {}
            None => {
                tracing::warn!("skill snapshot has no valid manifest; rebuilding");
                self.discard(cache_root, name)?;
                return Ok(Adopt::Vacant);
            }
        }
        if let Ok(tree) = lock_tree(&dir, self.limits) {
            self.verifies.fetch_add(1, Ordering::SeqCst);
            if tree.verify_hash(expected).unwrap_or(false) && tree.intact() {
                return Ok(Adopt::Adopted(Snapshot::new(name, expected, tree)));
            }
        }
        tracing::warn!("cached skill snapshot failed verification; rebuilding");
        self.discard(cache_root, name)?;
        Ok(Adopt::Vacant)
    }

    /// 流式复制进临时目录并边复制边校验，写清单、原子改名后加锁，再通过锁句柄复核一遍。
    pub(super) fn build(
        &self,
        cache_root: &Path,
        name: &str,
        source: &Path,
        expected: &str,
        account: Option<&SnapshotAccount>,
    ) -> Result<Snapshot, SkillScriptError> {
        self.builds.fetch_add(1, Ordering::SeqCst);
        let build_name = build_dir_name(name);
        let build_dir = cache_root.join(&build_name);
        std::fs::create_dir(&build_dir).map_err(|_| SkillScriptError::Execution)?;
        let final_dir = cache_root.join(name);
        let manifest = Manifest {
            dir_hash: expected.to_owned(),
            account: account.cloned(),
        };
        let built = copy_tree_hashed(source, &build_dir, self.limits)
            .and_then(|hash| {
                if hash == expected {
                    Ok(())
                } else {
                    Err(SkillScriptError::HashMismatch)
                }
            })
            // 清单先于改名落盘：改名后的快照目录一定有清单；中途崩溃只会留下半成品与孤立清单，
            // 下次绑定缓存根时清理。
            .and_then(|()| {
                write_manifest(cache_root, name, &manifest).map_err(|_| SkillScriptError::Execution)
            })
            .and_then(|()| {
                rename_with_retry(&build_dir, &final_dir).map_err(|_| SkillScriptError::Execution)
            });
        if let Err(error) = built {
            if let Err(cleanup) = remove_entry_dir(cache_root, &build_name) {
                tracing::warn!(%cleanup, "failed to remove skill snapshot build dir");
            }
            if let Err(cleanup) = remove_manifest(cache_root, name) {
                tracing::warn!(%cleanup, "failed to remove skill snapshot manifest");
            }
            return Err(error);
        }
        let tree = lock_tree(&final_dir, self.limits).map_err(|error| {
            let _ = remove_entry_dir(cache_root, name);
            match error {
                LockError::TooLarge => SkillScriptError::SnapshotTooLarge,
                LockError::Invalid | LockError::Io => SkillScriptError::Execution,
            }
        })?;
        self.verifies.fetch_add(1, Ordering::SeqCst);
        if !tree.verify_hash(expected).unwrap_or(false) || !tree.intact() {
            drop(tree);
            let _ = remove_entry_dir(cache_root, name);
            tracing::warn!("skill snapshot changed between build and lock");
            return Err(SkillScriptError::Execution);
        }
        Ok(Snapshot::new(name, expected, tree))
    }
}
