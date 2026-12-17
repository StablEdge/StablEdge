//! 按账号目录读安全档缓存（[`super::with_cache`] 与没有 `AppHandle` 的网关路由共用），并给网关路由
//! （本地 MCP `/secure/mcp/call`、插件接入卡）算对话的生效安全档。只读，不改状态、不广播。
//!
//! 生效档 = 本轮发送兜底（手机放宽档 + unrestricted 插件 → 这一轮按要确认）
//! ∨ 对话覆盖（已到期的按没有覆盖）∨ 全局默认（还没读到 sidecar 时按要确认，见 [`super::Cache::global`]）。
//! 不信 sidecar 自报的布尔值：sidecar 只给 thread_id。
use std::collections::HashSet;
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use super::{Cache, Source, CACHE};

/// 本轮被发送兜底改成「要确认」的对话（[`super::plugin_guard::turn_safety`] 每轮发送时重写）。
static TURN_FORCED_CONFIRM: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Mutex::default);

/// 记录这一轮发送兜底的结果；`forced=false` 时清掉上一轮的记录。
pub(crate) fn note_turn(thread_id: &str, forced: bool) {
    let mut set = TURN_FORCED_CONFIRM
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if forced {
        set.insert(thread_id.to_owned());
    } else {
        set.remove(thread_id);
    }
}

fn turn_forced(thread_id: &str) -> bool {
    TURN_FORCED_CONFIRM
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(thread_id)
}

/// 这一轮发送兜底是否生效：手机放宽档（auto_allow）却被判成要确认。
pub(crate) fn forced_by_fallback(row: Option<&super::Row>, decided: Option<bool>) -> bool {
    matches!(row, Some(row) if row.source == Source::Mobile && !row.level.enabled())
        && decided == Some(true)
}

/// 按账号目录读缓存；缓存属于别的账号（换账号、首次访问）时先重载。
pub(crate) fn with_cache_at<T>(root: &Path, read: impl FnOnce(&Cache) -> T) -> T {
    {
        let cache = CACHE.read().unwrap_or_else(|e| e.into_inner());
        if cache.root.as_deref() == Some(root) {
            return read(&cache);
        }
    }
    let mut cache = CACHE.write().unwrap_or_else(|e| e.into_inner());
    if cache.root.as_deref() != Some(root) {
        super::reload(&mut cache, root);
    }
    read(&cache)
}

/// 纯判定：对话覆盖未到期用覆盖，否则跟随全局默认。
pub(crate) fn enabled_in(cache: &Cache, thread_id: &str, now_ms: i64) -> bool {
    match cache.rows.get(thread_id) {
        Some(row) if row.expires_at.is_none_or(|at| at > now_ms) => row.level.enabled(),
        _ => cache.global().enabled(),
    }
}

/// 对话 `thread_id` 这一刻是否开着安全确认（true = 要确认）。
///
/// 缓存属于别的账号目录时只临时读一次表，不替换共享缓存（换账号的重载与广播归
/// [`super::on_account_switched`]）；全局默认属于本机 sidecar，照用缓存里的；读表失败按要确认。
pub(crate) fn confirmation_enabled(root: &Path, thread_id: &str, now_ms: i64) -> bool {
    if turn_forced(thread_id) {
        return true;
    }
    let global_level = {
        let cache = CACHE.read().unwrap_or_else(|e| e.into_inner());
        if cache.root.as_deref() == Some(root) {
            return enabled_in(&cache, thread_id, now_ms);
        }
        cache.global_level
    };
    match super::store::load(root) {
        Ok(loaded) => {
            let other = Cache {
                global_level,
                rows: loaded.rows,
                ..Cache::default()
            };
            enabled_in(&other, thread_id, now_ms)
        }
        Err(error) => {
            tracing::warn!(target: "thread_safety", %error, "gateway call: safety read failed");
            true
        }
    }
}

#[cfg(test)]
#[path = "effective_tests.rs"]
mod tests;
