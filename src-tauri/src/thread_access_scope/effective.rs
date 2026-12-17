//! 读对话覆盖：路径判定（`FileSecurityGuard`）与命令共用，没有 `AppHandle`。
//! 只读，不建库、不建表、不改状态、不广播。
use std::path::Path;

use super::{Cache, ScopeValue, CACHE};

/// 查一个对话的覆盖得到的三种结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Lookup {
    /// 这个对话单独设了值。
    Thread(ScopeValue),
    /// 没有覆盖，跟随全局。
    FollowGlobal,
    /// 覆盖读不出来。
    Unavailable,
}

impl Lookup {
    /// 生效值：对话覆盖优先，没有才用全局；读不出来按受限，绝不因为读失败而放宽。
    pub(crate) fn resolve(self, global: ScopeValue) -> ScopeValue {
        match self {
            Self::Thread(scope) => scope,
            Self::FollowGlobal => global,
            Self::Unavailable => ScopeValue::Restricted,
        }
    }
}

/// 按账号目录读缓存；缓存属于别的账号（换账号、首次访问）时先重载。读不出来返回 `None`。
pub(crate) fn with_cache_at<T>(root: &Path, read: impl FnOnce(&Cache) -> T) -> Option<T> {
    {
        let cache = CACHE.read().unwrap_or_else(|e| e.into_inner());
        if cache.root.as_deref() == Some(root) {
            return Some(read(&cache));
        }
        if cache.recently_failed(root) {
            return None;
        }
    }
    let mut cache = CACHE.write().unwrap_or_else(|e| e.into_inner());
    cache.ensure(root).then(|| read(&cache))
}

/// 对话 `thread_id` 有没有单独设访问范围。
pub(crate) fn lookup(root: &Path, thread_id: &str) -> Lookup {
    match with_cache_at(root, |cache| cache.rows.get(thread_id).map(|row| row.scope)) {
        Some(Some(scope)) => Lookup::Thread(scope),
        Some(None) => Lookup::FollowGlobal,
        None => Lookup::Unavailable,
    }
}
