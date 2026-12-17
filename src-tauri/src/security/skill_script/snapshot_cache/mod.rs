//! 已校验的 Skill 运行快照缓存（Q-87 方案甲）。
//!
//! 每次运行不再「整棵复制 + 现算哈希」，而是按 `dir_hash` 复用一份宿主私有的快照：
//!
//! - **构建**：源目录流式复制进缓存根下的 `.building-*` 临时目录，边复制边算哈希，
//!   与期望值一致才写下旁置清单、原子改名为 `<dir_hash 前 12 位>`（被占时带 `-1` … 后缀），
//!   随后以 `FILE_SHARE_READ` 锁住每个目录和文件，并通过锁句柄再全量校验一遍。
//! - **复用**：进程内已锁住的快照直接交给沙箱，不复制、不扫哈希；只列一次目录核对
//!   没有多出的项（共享模式拦不住新建文件）。
//! - **重启后首次复用**：先比旁置清单（完整 dir_hash 与账号），对不上就换下一个名字；对得上
//!   先锁、再通过锁句柄流式全量校验，不过就删掉重建。
//! - **淘汰**：合计 2 GiB / 15 万句柄封顶，按 LRU 淘汰没在用的快照；先放锁再精确删除。
//! - **内置授权**：只复用进程内已锁住的快照；未命中对源目录现算哈希，不建快照。
//!
//! 已知行为：注册表里的 `dir_hash` 不变时，命中的快照照原样运行——之后源目录被改动不影响
//! 运行内容（运行的是当初校验过的字节），直到重新扫描 / 安装更新了 `dir_hash`。
//!
//! 缓存根是 `<本机应用目录>/ss/<u8>`（Q-94，见 [`location`]）：在 user_root 之外，按账号分目录。
//! 快照基目录在产品目录保护里（`storage::data_root::DataRoot::protected_app_data_roots`），
//! Agent 文件工具和命令拒绝该路径。Windows 上缓存根与源目录在入口处转成 `\\?\` 绝对路径，
//! 复制、加锁、淘汰、删除都不受 MAX_PATH（260）限制；快照内路径长度另有上限
//! （`build::MAX_SNAPSHOT_PATH_UNITS`）。
//!
//! 非 Windows（Mac）没有共享模式锁，回退为每次运行复制到系统临时目录并当场校验。

mod build;
#[cfg(windows)]
mod evict;
#[cfg(windows)]
mod fill;
mod location;
#[cfg(windows)]
mod lock;
#[cfg(windows)]
mod manifest;
#[cfg(windows)]
mod naming;
#[cfg(windows)]
mod store;
#[cfg(windows)]
mod table;
#[cfg(test)]
mod tests;
#[cfg(all(test, windows))]
mod tests_evict;
#[cfg(all(test, windows))]
mod tests_location;
#[cfg(all(test, windows))]
mod tests_windows;

pub(crate) use location::LEGACY_CACHE_LOCATION;
#[cfg(test)]
pub(crate) use location::{legacy_cache_root, SNAPSHOT_CACHE_DOMAIN_ID};
pub(crate) use location::{snapshot_present, SnapshotAccount, SnapshotHome};

use super::error::SkillScriptError;
use std::path::{Path, PathBuf};

/// 构建临时目录前缀；启动后首次使用缓存根时清理崩溃留下的半成品。
#[cfg(windows)]
const BUILD_DIR_PREFIX: &str = ".building-";
/// 快照目录名取 dir_hash 的前 12 位十六进制（Q-94 为缩短路径从 32 位改短）。不靠它防碰撞：
/// 内存表与旁置清单都记完整哈希，对不上就换带后缀的名字。
#[cfg(windows)]
const SNAPSHOT_NAME_HEX: usize = 12;
/// 缓存合计字节上限（在用快照不淘汰，可短暂超出）。
pub(crate) const DEFAULT_MAX_CACHE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// 缓存合计持有句柄上限（每个快照目录 / 文件各一个）。
pub(crate) const DEFAULT_MAX_CACHE_HANDLES: usize = 150_000;

/// 一次运行持有的快照。持有期间快照不会被淘汰（Windows 上锁也一直在）。
#[derive(Debug)]
pub(crate) struct SnapshotLease {
    #[cfg(windows)]
    entry: std::sync::Arc<table::Snapshot>,
    #[cfg(not(windows))]
    _dir: tempfile::TempDir,
    #[cfg(not(windows))]
    root: PathBuf,
}

impl SnapshotLease {
    /// canonical 快照根，交给沙箱只读挂载、在其中解析脚本。
    pub(crate) fn root(&self) -> &Path {
        #[cfg(windows)]
        {
            self.entry.root()
        }
        #[cfg(not(windows))]
        {
            &self.root
        }
    }
}

/// 快照缓存。Windows 上是带锁的持久缓存；其他平台每次现建临时快照。
pub(crate) struct SnapshotCache {
    #[cfg(windows)]
    store: store::Store,
    /// 本进程已做过升级清理的 user_root（见 [`Self::purge_legacy_once`]）。
    #[cfg(windows)]
    legacy_checked: std::sync::Mutex<std::collections::HashSet<PathBuf>>,
}

impl std::fmt::Debug for SnapshotCache {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("SnapshotCache")
            .finish_non_exhaustive()
    }
}

impl Default for SnapshotCache {
    fn default() -> Self {
        Self::new()
    }
}

impl SnapshotCache {
    pub(crate) fn new() -> Self {
        Self::with_limits(DEFAULT_MAX_CACHE_BYTES, DEFAULT_MAX_CACHE_HANDLES)
    }

    /// 指定缓存总字节与总句柄上限（测试用小上限触发淘汰）。
    pub(crate) fn with_limits(max_bytes: u64, max_handles: usize) -> Self {
        #[cfg(not(windows))]
        let _ = (max_bytes, max_handles);
        Self {
            #[cfg(windows)]
            store: store::Store::new(build::SnapshotLimits::SKILL, max_bytes, max_handles),
            #[cfg(windows)]
            legacy_checked: Default::default(),
        }
    }

    /// 取得内容哈希等于 `expected` 的快照（命中复用，未命中从 `source` 构建）。阻塞调用，
    /// 调用方须在 `spawn_blocking` 里执行。
    pub(crate) fn acquire(
        &self,
        cache_root: &Path,
        source: &Path,
        expected: &str,
    ) -> Result<SnapshotLease, SkillScriptError> {
        #[cfg(windows)]
        {
            let entry = self
                .store
                .acquire(&long_path(cache_root), &long_path(source), expected)?;
            Ok(SnapshotLease { entry })
        }
        #[cfg(not(windows))]
        {
            let _ = cache_root;
            if !is_dir_hash(expected) {
                return Err(SkillScriptError::HashMismatch);
            }
            let dir = build::build_temp_snapshot(source, expected)?;
            let root = dir
                .path()
                .canonicalize()
                .map_err(|_| SkillScriptError::Execution)?;
            Ok(SnapshotLease { _dir: dir, root })
        }
    }

    /// 内置 Skill 授权用：确认存在内容哈希等于 `expected` 的副本，返回读 `SKILL.md` 的根。
    ///
    /// Windows 上本进程已锁住且清单完好的快照命中时不重算哈希（快照本身就是之后要运行的
    /// 那份字节）。未命中（含重启后磁盘上的冷快照）不建快照，对源目录现算哈希、从源目录
    /// 读 `SKILL.md`，与 Q-87 之前一致；快照留到执行时再建，授权不承担复制和加锁的耗时。
    pub(crate) fn verify_for_grant(
        &self,
        cache_root: &Path,
        source: &Path,
        expected: &str,
    ) -> Result<(PathBuf, Option<SnapshotLease>), SkillScriptError> {
        #[cfg(windows)]
        if let Some(entry) = self.store.peek(&long_path(cache_root), expected) {
            let lease = SnapshotLease { entry };
            return Ok((lease.root().to_path_buf(), Some(lease)));
        }
        #[cfg(not(windows))]
        let _ = cache_root;
        let actual = crate::commands::skills::db::compute_dir_hash(&source.to_string_lossy());
        if !is_dir_hash(expected) || actual != expected {
            return Err(SkillScriptError::HashMismatch);
        }
        Ok((source.to_path_buf(), None))
    }

    /// 运行结束后归还快照：目录清单仍与加锁时一致返回 `true`；否则丢弃该快照
    /// （下次重建）并返回 `false`，调用方据此判本次运行无效。阻塞调用。
    pub(crate) fn finish(&self, cache_root: &Path, lease: SnapshotLease) -> bool {
        #[cfg(windows)]
        {
            self.store.finish(&long_path(cache_root), lease.entry)
        }
        #[cfg(not(windows))]
        {
            let _ = (cache_root, lease);
            true
        }
    }

    /// 放掉本进程在 `cache_root` 上持有的全部快照锁和缓存根句柄（账号切换、storage reset 清理之前，
    /// 经 [`Self::release_account`] / [`Self::purge_account`] 调用）。之后再用会重新绑定。还在运行的
    /// 租约各自持有句柄，用完即放。阻塞调用。
    pub(crate) fn release_root(&self, cache_root: &Path) {
        #[cfg(windows)]
        self.store.release_root(&long_path(cache_root));
        #[cfg(not(windows))]
        let _ = cache_root;
    }

    /// （构建次数，全量校验次数）；测试用来证明命中时没有复制、没有扫哈希。
    #[cfg(test)]
    pub(crate) fn stats(&self) -> (usize, usize) {
        #[cfg(windows)]
        {
            self.store.stats()
        }
        #[cfg(not(windows))]
        {
            (0, 0)
        }
    }
}

/// 转成 `\\?\` 绝对路径（[`to_verbatim`]）；转不了时原样使用。同一缓存根每次转出的结果相同，
/// 内存表的绑定比较因此保持一致。
///
/// [`to_verbatim`]: crate::security::path_norm::to_verbatim
#[cfg(windows)]
fn long_path(path: &Path) -> PathBuf {
    crate::security::path_norm::to_verbatim(path).unwrap_or_else(|_| path.to_path_buf())
}

fn is_dir_hash(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
