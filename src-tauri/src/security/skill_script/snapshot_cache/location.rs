//! 快照缓存的位置（Q-94）：`<本机应用目录>/ss/<u8>/`。
//!
//! - `<本机应用目录>/ss` 是快照基目录，由 `storage::data_root::skill_snapshot_base` 给出：Windows 上
//!   是 `%LOCALAPPDATA%\StablEdge\ss`，内部版是 `%LOCALAPPDATA%\StablEdge Internal\ss`，两个形态不共用。
//! - `<u8>` 是账号键（物理 tenant 键 + user 键）的 8 位短哈希。短哈希会撞：账号目录里的 `.account`
//!   记完整账号键，用前全量比对；被别的账号占着就依次换 `<u8>-1` … `<u8>-15`。
//!
//! 缓存根挪出 user_root 后路径短了一大截，而且账号认领（改名 / 复制 user_root）与 storage reset
//! 删除 user_root 都碰不到它：reset 按账号单独清理（[`SnapshotCache::purge_account`]），升级前留在
//! user_root 里的旧缓存根由 [`SnapshotCache::purge_legacy`] 删除。

use super::super::error::SkillScriptError;
use super::SnapshotCache;
use crate::state::AccountScopeSnapshot;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// 账号目录里记完整账号键的清单文件名。
#[cfg(windows)]
pub(super) const ACCOUNT_MANIFEST: &str = ".account";
/// 账号目录名取账号键哈希的前 8 位十六进制。
const ACCOUNT_KEY_HEX: usize = 8;
/// 升级前（Q-94 之前）缓存根在私有目录段下的目录名。只有 Windows 建过它。
#[cfg(any(windows, test))]
const LEGACY_CACHE_DIR: &str = "skill-snapshots";
/// 快照缓存在存储域登记（`storage::domains`）里的域 id；登记测试按它查找，两边对不上即失败。
pub(crate) const SNAPSHOT_CACHE_DOMAIN_ID: &str = "user.skill_snapshot_cache";
/// 旧缓存根在存储域登记里的写法（私有目录段按形态，与 [`legacy_cache_root`] 一致，登记测试核对）。
#[cfg(not(feature = "me"))]
pub(crate) const LEGACY_CACHE_LOCATION: &str = "<user_root>/.stabledge/skill-snapshots";
#[cfg(feature = "me")]
pub(crate) const LEGACY_CACHE_LOCATION: &str = "<user_root>/.stabledge-me/skill-snapshots";

/// 快照所属账号：物理租户键与用户键，与 user_root 的 `tenants/<租户键>/users/<用户键>` 一一对应。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct SnapshotAccount {
    pub(crate) tenant: String,
    pub(crate) user: String,
}

impl SnapshotAccount {
    pub(crate) fn of(scope: &AccountScopeSnapshot) -> Self {
        Self {
            tenant: scope.storage_tenant_key.clone(),
            user: scope.storage_user_key.clone(),
        }
    }

    /// 账号目录名 `<u8>`：`sha256(租户键 \0 用户键)` 的前 8 位小写十六进制。
    pub(crate) fn key(&self) -> String {
        let mut digest = Sha256::new();
        digest.update(self.tenant.as_bytes());
        digest.update([0]);
        digest.update(self.user.as_bytes());
        format!("{:x}", digest.finalize())[..ACCOUNT_KEY_HEX].to_owned()
    }
}

/// 一个账号的快照位置：快照基目录（取不到时为 `None`，用到时 fail-closed）与账号。
#[derive(Debug, Clone)]
pub(crate) struct SnapshotHome {
    pub(crate) base: Option<PathBuf>,
    pub(crate) account: SnapshotAccount,
}

impl SnapshotHome {
    /// 本账号的首选目录 `<base>/<u8>`（不含碰撞后缀，不碰磁盘）。
    pub(crate) fn primary_dir(&self) -> Option<PathBuf> {
        self.base.as_ref().map(|base| base.join(self.account.key()))
    }

    /// 基目录下有没有 `.account` 记着本账号的缓存根。与 [`SnapshotCache::purge_account`] 用同一段
    /// 查找，只读、不建目录；基目录取不到或非 Windows（不建持久缓存）时为 `false`。
    pub(crate) fn has_account_dir(&self) -> bool {
        #[cfg(windows)]
        if let Some(base) = self.base.as_deref() {
            return !disk::find_account_dirs(&super::long_path(base), &self.account).is_empty();
        }
        false
    }
}

/// storage reset 预览里域 `domain_id` 在 user_root 之外的那一份是否存在。只认快照缓存域：在进程的
/// 快照基目录（`storage::data_root::skill_snapshot_base`，与运行时同一来源）下找本账号的缓存根。
/// 其余域返回 `false`，不碰磁盘，仍由预览按 `<user_root>` 解析。
pub(crate) fn snapshot_present(domain_id: &str, scope: &AccountScopeSnapshot) -> bool {
    snapshot_present_in(
        domain_id,
        scope,
        crate::storage::data_root::skill_snapshot_base,
    )
}

/// [`snapshot_present`] 的基目录注入版本（测试用临时目录）。`base` 只在域 id 对上时调用。
pub(super) fn snapshot_present_in(
    domain_id: &str,
    scope: &AccountScopeSnapshot,
    base: impl FnOnce() -> Option<PathBuf>,
) -> bool {
    if domain_id != SNAPSHOT_CACHE_DOMAIN_ID {
        return false;
    }
    let account = SnapshotAccount::of(scope);
    SnapshotHome {
        base: base(),
        account,
    }
    .has_account_dir()
}

/// 升级前的旧缓存根 `<user_root>/.stabledge/skill-snapshots`，只用于升级清理与登记。
#[cfg(any(windows, test))]
pub(crate) fn legacy_cache_root(user_root: &Path) -> PathBuf {
    user_root
        .join(crate::security::fs_guard::PRIVATE_DATA_DIR)
        .join(LEGACY_CACHE_DIR)
}

impl SnapshotCache {
    /// 本账号的缓存根（`<base>/<u8>` 或带后缀的那个）；还没有就建，并写入 `.account`。阻塞调用。
    pub(crate) fn account_root(&self, home: &SnapshotHome) -> Result<PathBuf, SkillScriptError> {
        #[cfg(windows)]
        {
            let Some(base) = home.base.as_deref() else {
                tracing::warn!("skill snapshot base dir unavailable");
                return Err(SkillScriptError::Execution);
            };
            disk::resolve_account_dir(&super::long_path(base), &home.account).map_err(|error| {
                tracing::warn!(%error, "failed to prepare skill snapshot account dir");
                SkillScriptError::Execution
            })
        }
        #[cfg(not(windows))]
        {
            // 非 Windows 每次运行现建临时快照，用不到缓存根：只给出路径，不建目录。
            Ok(home.primary_dir().unwrap_or_default())
        }
    }

    /// 内置授权查表用的缓存根：只找已有的本账号目录，不建目录、不写文件。找不到时给首选目录
    /// 的路径（内存表没绑定它，查表必不命中）。
    pub(crate) fn existing_account_root(&self, home: &SnapshotHome) -> PathBuf {
        #[cfg(windows)]
        if let Some(base) = home.base.as_deref() {
            if let Some(dir) = disk::find_account_dirs(&super::long_path(base), &home.account)
                .into_iter()
                .next()
            {
                return dir;
            }
        }
        home.primary_dir().unwrap_or_default()
    }

    /// 账号切换：放掉本进程在本账号缓存根上的全部锁。阻塞调用。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub(crate) fn release_account(&self, home: &SnapshotHome) {
        #[cfg(windows)]
        if let Some(base) = home.base.as_deref() {
            for dir in disk::find_account_dirs(&super::long_path(base), &home.account) {
                self.release_root(&dir);
            }
        }
        #[cfg(not(windows))]
        let _ = home;
    }

    /// storage reset：按 `<u8>` 找到本账号的缓存根，先放锁，再精确删除其中的快照、构建目录、清单与
    /// `.account`，最后删掉空目录。返回删掉的账号目录数。还在运行的租约占着的快照删不掉，返回错误。
    pub(crate) fn purge_account(&self, home: &SnapshotHome) -> std::io::Result<usize> {
        #[cfg(windows)]
        {
            let Some(base) = home.base.as_deref() else {
                return Ok(0);
            };
            let mut removed = 0;
            for dir in disk::find_account_dirs(&super::long_path(base), &home.account) {
                self.release_root(&dir);
                super::evict::remove_account_dir(&dir)?;
                removed += 1;
            }
            Ok(removed)
        }
        #[cfg(not(windows))]
        {
            let _ = home;
            Ok(0)
        }
    }

    /// 升级清理的入口（运行准备与内置授权调用）：每个 user_root 每个进程只做一次
    /// [`Self::purge_legacy`]。失败已记日志、不影响本次运行，下次启动再试。阻塞调用。
    pub(crate) fn purge_legacy_once(&self, user_root: &Path) {
        #[cfg(windows)]
        {
            let first = self
                .legacy_checked
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .insert(user_root.to_path_buf());
            if first {
                let _ = self.purge_legacy(user_root);
            }
        }
        #[cfg(not(windows))]
        let _ = user_root;
    }

    /// 升级清理：删掉 user_root 下升级前的旧缓存根。先放掉本进程在旧根上的锁，再按名字形状精确
    /// 删除旧快照与旧构建目录，最后删掉空目录。旧根不存在返回 `Ok(false)`。阻塞调用。
    #[cfg(windows)]
    pub(crate) fn purge_legacy(&self, user_root: &Path) -> std::io::Result<bool> {
        let legacy = super::long_path(&legacy_cache_root(user_root));
        self.release_root(&legacy);
        let removed = super::evict::remove_legacy_root(&legacy);
        match &removed {
            Ok(true) => tracing::info!("removed legacy skill snapshot cache"),
            Ok(false) => {}
            Err(error) => tracing::warn!(%error, "failed to remove legacy skill snapshot cache"),
        }
        removed
    }
}

/// 账号目录的磁盘操作（仅 Windows）。
#[cfg(windows)]
mod disk {
    use super::super::evict::is_real_dir;
    use super::super::manifest::{read_json, write_json};
    use super::super::naming::suffixed_names;
    use super::{SnapshotAccount, ACCOUNT_MANIFEST};
    use std::io;
    use std::path::{Path, PathBuf};

    /// 依次尝试 `<u8>`、`<u8>-1` …：空位就建目录并写 `.account`；`.account` 记的正是本账号就复用；
    /// 被别的账号、文件或链接占着就看下一个。
    pub(super) fn resolve_account_dir(
        base: &Path,
        account: &SnapshotAccount,
    ) -> io::Result<PathBuf> {
        std::fs::create_dir_all(base)?;
        if !is_real_dir(base) {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        }
        for name in suffixed_names(&account.key()) {
            let dir = base.join(&name);
            match std::fs::create_dir(&dir) {
                Ok(()) => {
                    write_json(&dir.join(ACCOUNT_MANIFEST), account)?;
                    return Ok(dir);
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
            if !is_real_dir(&dir) {
                continue;
            }
            match read_json::<SnapshotAccount>(&dir.join(ACCOUNT_MANIFEST)) {
                Some(owner) if owner == *account => return Ok(dir),
                Some(_) => continue,
                // 建目录后、写 `.account` 前中断留下的空位：认领它。里面若有快照，各自的清单记着
                // 账号，不是本账号的不会被复用。
                None => {
                    write_json(&dir.join(ACCOUNT_MANIFEST), account)?;
                    return Ok(dir);
                }
            }
        }
        Err(io::Error::other("no free skill snapshot account dir"))
    }

    /// 已有的、`.account` 记的正是本账号的账号目录（正常只有一个）。不建目录、不写文件。
    pub(super) fn find_account_dirs(base: &Path, account: &SnapshotAccount) -> Vec<PathBuf> {
        suffixed_names(&account.key())
            .map(|name| base.join(name))
            .filter(|dir| {
                is_real_dir(dir)
                    && read_json::<SnapshotAccount>(&dir.join(ACCOUNT_MANIFEST)).as_ref()
                        == Some(account)
            })
            .collect()
    }
}
