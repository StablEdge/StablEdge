//! 远端规则索引缓存（方案 B）。
//!
//! 每轮对话开头和预检刷新都会以 `include_index` 请求全工作区索引；远端即使改用
//! `find`，每次仍要一次 exec 往返和若干 SFTP 读取。这里按 `(SSH profile, 规范化根)`
//! 缓存最近一次扫描结果：
//! - 完整索引保留 [`REMOTE_INDEX_CACHE_TTL`]；
//! - 不完整索引（剪掉忽略目录、预算耗尽或回退扫描被截断）只保留更短的
//!   [`REMOTE_INDEX_CACHE_INCOMPLETE_TTL`]，让被截断的结果尽快重扫；
//! - 扫描失败不缓存；
//! - 规则文件经宿主写入 / 恢复 / 删除成功后由 [`invalidate_remote_index`] 立即失效；
//!   文件管理器的远端写操作经 [`invalidate_remote_index_after_fs_change`] 失效。
//!
//! 条目里的成员身份按命中时的请求成员重新标注，同一根在单项目与联调组下共享缓存。

use super::contracts::{ProjectInstructionIndexEntry, ProjectMemberRoot};
use super::index::IndexSnapshot;
use crate::security::error::SecurityError;
use crate::security::rule_proposal::io::is_project_instructions_path;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// 完整远端索引的缓存有效期。
pub(super) const REMOTE_INDEX_CACHE_TTL: Duration = Duration::from_secs(60);
/// 不完整远端索引的缓存有效期（短于完整索引，尽快收敛到完整结果）。
pub(super) const REMOTE_INDEX_CACHE_INCOMPLETE_TTL: Duration = Duration::from_secs(15);
/// 缓存条目上限；超出时先清过期条目，再淘汰最早过期的条目。
const REMOTE_INDEX_CACHE_MAX_ENTRIES: usize = 64;
const REMOTE_PATH_SEPARATOR: char = '/';

/// 文件管理器对远端路径的改动类型，决定规则索引缓存是否失效。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RemoteFsChange {
    /// 写入或新建单个文件：只有规则文件本身影响索引。
    FileWrite,
    /// 删除、重命名、复制或传输：整棵目录树可能进出，无条件失效相关根。
    TreeChange,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct CacheKey {
    profile_id: String,
    root: String,
}

impl CacheKey {
    fn new(profile_id: &str, root: &str) -> Self {
        Self {
            profile_id: profile_id.to_string(),
            root: root.to_string(),
        }
    }
}

struct CachedIndex {
    complete: bool,
    entries: Vec<ProjectInstructionIndexEntry>,
    expires_at: Instant,
}

#[derive(Default)]
pub(super) struct RemoteIndexCache {
    slots: HashMap<CacheKey, CachedIndex>,
}

fn ttl_for(complete: bool) -> Duration {
    if complete {
        REMOTE_INDEX_CACHE_TTL
    } else {
        REMOTE_INDEX_CACHE_INCOMPLETE_TTL
    }
}

/// `path` 是否落在 `root` 之内（按完整路径段比较，`/srv/a` 不覆盖 `/srv/ab`）。
fn path_within_root(root: &str, path: &str) -> bool {
    let root = root.trim_end_matches(REMOTE_PATH_SEPARATOR);
    if root.is_empty() || path == root {
        return true;
    }
    path.strip_prefix(root)
        .is_some_and(|rest| rest.starts_with(REMOTE_PATH_SEPARATOR))
}

impl RemoteIndexCache {
    pub(super) fn get(
        &mut self,
        profile_id: &str,
        root: &str,
        member: &ProjectMemberRoot,
        now: Instant,
    ) -> Option<IndexSnapshot> {
        let key = CacheKey::new(profile_id, root);
        let cached = self.slots.get(&key)?;
        if now >= cached.expires_at {
            self.slots.remove(&key);
            return None;
        }
        let entries = cached
            .entries
            .iter()
            .cloned()
            .map(|mut entry| {
                entry.member_id = member.member_id().to_string();
                entry.member_name = member.member_name().to_string();
                entry
            })
            .collect();
        Some(IndexSnapshot {
            complete: cached.complete,
            entries,
        })
    }

    pub(super) fn insert(
        &mut self,
        profile_id: &str,
        root: &str,
        snapshot: &IndexSnapshot,
        now: Instant,
    ) {
        self.slots.retain(|_, cached| now < cached.expires_at);
        if self.slots.len() >= REMOTE_INDEX_CACHE_MAX_ENTRIES {
            if let Some(oldest) = self
                .slots
                .iter()
                .min_by_key(|(_, cached)| cached.expires_at)
                .map(|(key, _)| key.clone())
            {
                self.slots.remove(&oldest);
            }
        }
        self.slots.insert(
            CacheKey::new(profile_id, root),
            CachedIndex {
                complete: snapshot.complete,
                entries: snapshot.entries.clone(),
                expires_at: now + ttl_for(snapshot.complete),
            },
        );
    }

    /// 删除该 profile 下所有覆盖 `path` 的根的缓存。
    pub(super) fn invalidate(&mut self, profile_id: &str, path: &str) -> usize {
        let before = self.slots.len();
        self.slots
            .retain(|key, _| key.profile_id != profile_id || !path_within_root(&key.root, path));
        before - self.slots.len()
    }

    /// 按文件系统改动类型失效：单文件写入只认规则文件名；目录树改动同时失效
    /// 覆盖该路径的根与位于该路径之下的根（删除 / 移动根的祖先目录）。
    pub(super) fn invalidate_for_fs_change(
        &mut self,
        profile_id: &str,
        path: &str,
        change: RemoteFsChange,
    ) -> usize {
        match change {
            RemoteFsChange::FileWrite if is_project_instructions_path(path) => {
                self.invalidate(profile_id, path)
            }
            RemoteFsChange::FileWrite => 0,
            RemoteFsChange::TreeChange => {
                let before = self.slots.len();
                self.slots.retain(|key, _| {
                    key.profile_id != profile_id
                        || !(path_within_root(&key.root, path) || path_within_root(path, &key.root))
                });
                before - self.slots.len()
            }
        }
    }
}

fn shared() -> &'static Mutex<RemoteIndexCache> {
    static CACHE: OnceLock<Mutex<RemoteIndexCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(RemoteIndexCache::default()))
}

fn with_cache<T>(action: impl FnOnce(&mut RemoteIndexCache) -> T) -> T {
    // 锁内只做内存操作；中毒说明另一线程在改表时 panic，表本身仍可安全复用。
    let mut guard = shared()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    action(&mut guard)
}

/// 命中缓存直接返回、不调用 `scan`（不建连、不 exec、不走 SFTP）；未命中时扫描，
/// 成功结果按完整度入缓存，失败原样返回且不缓存。
pub(super) async fn index_with_cache<F, Fut>(
    profile_id: &str,
    root: &str,
    member: &ProjectMemberRoot,
    scan: F,
) -> Result<IndexSnapshot, SecurityError>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<IndexSnapshot, SecurityError>>,
{
    if let Some(cached) = cached_remote_index(profile_id, root, member) {
        return Ok(cached);
    }
    let snapshot = scan().await?;
    store_remote_index(profile_id, root, &snapshot);
    Ok(snapshot)
}

fn cached_remote_index(
    profile_id: &str,
    root: &str,
    member: &ProjectMemberRoot,
) -> Option<IndexSnapshot> {
    with_cache(|cache| cache.get(profile_id, root, member, Instant::now()))
}

fn store_remote_index(profile_id: &str, root: &str, snapshot: &IndexSnapshot) {
    with_cache(|cache| cache.insert(profile_id, root, snapshot, Instant::now()));
}

/// 规则文件在远端写入、恢复或删除成功后调用：`path` 为被改动文件的远端绝对路径。
pub(crate) fn invalidate_remote_index(profile_id: &str, path: &str) {
    log_invalidated(
        profile_id,
        with_cache(|cache| cache.invalidate(profile_id, path)),
    );
}

/// 文件管理器等不经规则提案通道的远端写操作结束后调用，见 [`RemoteFsChange`]。
pub(crate) fn invalidate_remote_index_after_fs_change(
    profile_id: &str,
    path: &str,
    change: RemoteFsChange,
) {
    let removed = with_cache(|cache| cache.invalidate_for_fs_change(profile_id, path, change));
    log_invalidated(profile_id, removed);
}

fn log_invalidated(profile_id: &str, removed: usize) {
    if removed > 0 {
        tracing::debug!(
            profile_id,
            removed,
            "remote project instruction index cache invalidated"
        );
    }
}

#[cfg(test)]
#[path = "remote_index_cache_tests.rs"]
mod tests;
