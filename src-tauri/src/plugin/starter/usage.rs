//! 插件「最近一次使用」时间，只用来排示例卡里插件之间的先后（方案 §4.3 第 2 条）。
//!
//! 两个来源取较大值：
//! - 插件发起的消息：`plugin_agent_run` 审计表里 `outcome = accepted` 的最近一行（表只留 30
//!   天）。示例卡的 send 走插件发起链路，也落在这里。
//! - 打开插件工作区、点击示例卡：宿主写进插件包根目录下的 [`STARTER_USAGE_FILE`]
//!   （plugin_id → Unix 毫秒），同一插件 [`TOUCH_MIN_INTERVAL_MS`] 内只写一次。
//!
//! 只存 plugin_id 和时间，不存卡片内容。读写失败只告警，排序退回安装时间。

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::Connection;

use crate::plugin::layout::{is_reserved_plugin_id, STARTER_USAGE_FILE};
use crate::storage::json_store::atomic_write;

/// 同一插件两次落盘的最小间隔，避免反复开关工作区时频繁写文件。
pub(crate) const TOUCH_MIN_INTERVAL_MS: i64 = 60_000;
/// 文件里最多记这么多插件，超出时丢掉最久没用的。
const MAX_TRACKED_PLUGINS: usize = 256;

const LAST_AGENT_RUN_SQL: &str = "SELECT plugin_id, MAX(created_at) FROM plugin_agent_run \
     WHERE outcome = 'accepted' GROUP BY plugin_id";

/// 读-改-写整个文件，进程内串行。
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// plugin_id → 最近使用时间（Unix 毫秒）。
pub(crate) type LastUsed = HashMap<String, i64>;

fn read_file(plugin_root: &Path) -> LastUsed {
    match std::fs::read(plugin_root.join(STARTER_USAGE_FILE)) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|error| {
            tracing::warn!(%error, "starter usage file is invalid; ignored");
            LastUsed::new()
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => LastUsed::new(),
        Err(error) => {
            tracing::warn!(%error, "starter usage file read failed");
            LastUsed::new()
        }
    }
}

/// 记一次使用：打开工作区、点击示例卡时调用。保留 id（开发预览）不记；失败只告警。
pub(crate) fn touch(plugin_root: &Path, plugin_id: &str, now_ms: i64) {
    if is_reserved_plugin_id(plugin_id) {
        return;
    }
    let _guard = WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut usage = read_file(plugin_root);
    if !record_use(&mut usage, plugin_id, now_ms) {
        return;
    }
    let result = serde_json::to_vec(&usage)
        .map_err(|error| error.to_string())
        .and_then(|bytes| atomic_write(&plugin_root.join(STARTER_USAGE_FILE), &bytes));
    if let Err(error) = result {
        tracing::warn!(plugin_id, %error, "starter usage write failed");
    }
}

/// 更新内存里的记录；返回是否需要落盘（间隔内重复使用不写）。
pub(crate) fn record_use(usage: &mut LastUsed, plugin_id: &str, now_ms: i64) -> bool {
    let recent = usage
        .get(plugin_id)
        .is_some_and(|last| (0..TOUCH_MIN_INTERVAL_MS).contains(&(now_ms - last)));
    if recent {
        return false;
    }
    usage.insert(plugin_id.to_owned(), now_ms);
    while usage.len() > MAX_TRACKED_PLUGINS {
        let Some(oldest) = usage
            .iter()
            .min_by(|a, b| a.1.cmp(b.1).then_with(|| a.0.cmp(b.0)))
            .map(|(id, _)| id.clone())
        else {
            break;
        };
        usage.remove(&oldest);
    }
    true
}

fn last_agent_runs(conn: &Connection) -> rusqlite::Result<LastUsed> {
    let mut statement = conn.prepare(LAST_AGENT_RUN_SQL)?;
    let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    rows.collect()
}

/// 同一插件取两边较大的时间。
pub(crate) fn merge_latest(usage: &mut LastUsed, other: LastUsed) {
    for (plugin_id, at) in other {
        let entry = usage.entry(plugin_id).or_insert(at);
        *entry = (*entry).max(at);
    }
}

/// 合并使用记录文件和插件发起消息的审计。
pub(crate) fn load_last_used(user_root: &Path, plugin_root: &Path) -> LastUsed {
    let mut usage = read_file(plugin_root);
    match crate::storage::db::open_user_db(user_root).and_then(|conn| last_agent_runs(&conn)) {
        Ok(runs) => merge_latest(&mut usage, runs),
        Err(error) => tracing::warn!(%error, "starter usage audit read failed"),
    }
    usage
}

/// 插件之间的先后：用过的按最近使用从近到远，没用过的排在后面；再按安装时间从新到旧，
/// 最后按 plugin_id，保证顺序稳定。`key` 返回 `(plugin_id, installed_at)`。
pub(crate) fn order_by_recent_use<T>(
    items: &mut [T],
    usage: &LastUsed,
    key: impl Fn(&T) -> (&str, i64),
) {
    items.sort_by(|a, b| {
        let (a_id, a_installed) = key(a);
        let (b_id, b_installed) = key(b);
        let a_used = usage.get(a_id).copied();
        let b_used = usage.get(b_id).copied();
        b_used
            .cmp(&a_used)
            .then(b_installed.cmp(&a_installed))
            .then_with(|| a_id.cmp(b_id))
    });
}

#[cfg(test)]
#[path = "usage_tests.rs"]
mod tests;
