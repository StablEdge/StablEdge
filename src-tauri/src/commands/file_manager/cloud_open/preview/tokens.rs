//! 预览 token 表（进程内存，不落盘）。
//!
//! - token 是 `Uuid::new_v4().simple()`，URL 里只出现它，不带路径；
//! - 每条记下签发时的 `user_root`，读取时不一致就当不存在，换账号后自然失效；
//! - 闲置 [`PREVIEW_IDLE_TTL`] 作废，每次命中续期；过期项在下一次签发或读取时清掉；
//! - 最多 [`MAX_PREVIEW_TOKENS`] 条，超出时按 `last_used` 淘汰最旧的；
//! - 同一账号同一对象再次签发时复用还活着的 token。
//!
//! 时间由调用方传入，测试直接驱动。

use super::constants::{MAX_PREVIEW_TOKENS, PREVIEW_IDLE_TTL};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Instant;

#[derive(Debug, Clone)]
struct PreviewEntry {
    /// 签发时的 `state.user_root()`。
    user_root: PathBuf,
    /// 已规范化的 32 位十六进制对象 UUID。
    object_uuid: String,
    /// 签发时 canonicalize 过的缓存文件路径。
    path: PathBuf,
    /// 来自 `crate::media_types`，只会是 `PREVIEW_MEDIA_PREFIXES` 里的类型。
    media_type: &'static str,
    last_used: Instant,
}

/// token 命中后可读取的文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PreviewTarget {
    pub path: PathBuf,
    pub media_type: &'static str,
}

#[derive(Debug, Default)]
pub(crate) struct TokenTable {
    entries: HashMap<String, PreviewEntry>,
}

fn new_token() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

fn expired(entry: &PreviewEntry, now: Instant) -> bool {
    now.saturating_duration_since(entry.last_used) >= PREVIEW_IDLE_TTL
}

impl TokenTable {
    fn prune(&mut self, now: Instant) {
        self.entries.retain(|_, entry| !expired(entry, now));
    }

    fn evict_oldest(&mut self) {
        let oldest = self
            .entries
            .iter()
            .min_by_key(|(_, entry)| entry.last_used)
            .map(|(token, _)| token.clone());
        if let Some(token) = oldest {
            self.entries.remove(&token);
        }
    }

    /// 签发（或复用）一个 token。复用时刷新路径与类型（新版本的文件名可能变了）。
    pub(crate) fn issue(
        &mut self,
        user_root: &Path,
        object_uuid: &str,
        path: PathBuf,
        media_type: &'static str,
        now: Instant,
    ) -> String {
        self.prune(now);
        let reused = self
            .entries
            .iter_mut()
            .find(|(_, entry)| entry.object_uuid == object_uuid && entry.user_root == user_root);
        if let Some((token, entry)) = reused {
            entry.path = path;
            entry.media_type = media_type;
            entry.last_used = now;
            return token.clone();
        }
        while self.entries.len() >= MAX_PREVIEW_TOKENS {
            self.evict_oldest();
        }
        let token = new_token();
        self.entries.insert(
            token.clone(),
            PreviewEntry {
                user_root: user_root.to_path_buf(),
                object_uuid: object_uuid.to_string(),
                path,
                media_type,
                last_used: now,
            },
        );
        token
    }

    /// 按 token 取文件；不存在、已过期或账号不一致时返回 `None`。命中时续期。
    pub(crate) fn resolve(
        &mut self,
        token: &str,
        user_root: &Path,
        now: Instant,
    ) -> Option<PreviewTarget> {
        self.prune(now);
        let entry = self.entries.get_mut(token)?;
        if entry.user_root != user_root {
            return None;
        }
        entry.last_used = now;
        Some(PreviewTarget {
            path: entry.path.clone(),
            media_type: entry.media_type,
        })
    }

    /// 当前账号下还有活 token 的对象（缓存回收时不能删它们）。
    pub(crate) fn live_object_uuids(&mut self, user_root: &Path, now: Instant) -> Vec<String> {
        self.prune(now);
        self.entries
            .values()
            .filter(|entry| entry.user_root == user_root)
            .map(|entry| entry.object_uuid.clone())
            .collect()
    }

    /// 表里的条目数（含其它账号的；测试用）。
    #[cfg(test)]
    pub(crate) fn token_count(&self) -> usize {
        self.entries.len()
    }
}

/// 进程级 token 表。
pub(crate) fn global_table() -> &'static Mutex<TokenTable> {
    static TABLE: OnceLock<Mutex<TokenTable>> = OnceLock::new();
    TABLE.get_or_init(|| Mutex::new(TokenTable::default()))
}

/// 取锁；锁中毒时照常使用（表里只有可丢弃的缓存信息）。
pub(crate) fn lock_table(table: &Mutex<TokenTable>) -> MutexGuard<'_, TokenTable> {
    match table.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}
