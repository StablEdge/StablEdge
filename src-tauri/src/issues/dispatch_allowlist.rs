//! 派发白名单（UB 同步域 `dispatch_prefs`，契约 v2，迁移 056）在宿主的内存快照与判定。
//!
//! 白名单只决定「同事派来的任务默认能否运行命令、联网」（[`super::exec_cap_choice`] 的默认值），不决定
//! 任务能不能派、能不能收到。快照由 `sync::dispatch_prefs` 写入：同步域拉取、白名单命令写后重读、
//! 读执行权限状态或认领投递时发现还没有快照的补拉。
//! - 作用域是本机任务库（企业 + 账号，同 [`super::assigner_relation::owner_key`]），切换企业或账号后旧快照
//!   读不到；
//! - 只在内存：重启后第一次拉到之前按「不在名单」处理（不允许）；
//! - 到期按宿主时钟判（`now >= expires_at`），并用拉取时 UB 回的 `server_now` 修正本机时钟偏差；
//! - 默认允许须同时满足：有条目、未移出、`active`（派发人仍是本企业在职成员）、未到期。仍在名单但已到期 →
//!   [`Standing::Lapsed`]；已移出、`active=false` 或没有条目 → [`Standing::Absent`]；
//! - 快照内容变了让执行封顶的短缓存失效；到期不发事件，靠短缓存自身的 TTL 兜底。
//!
//! 测试构建里按线程隔离。

use super::assigner_relation::owner_key;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 同时保留快照的作用域上限：满了整表清空（清掉的按「不在名单」，直到下一次拉取）。
#[cfg_attr(feature = "me", allow(dead_code))] // 快照由统一同步写，Me 不编 `sync/`（D12b）
pub const ALLOWLIST_MAX_OWNERS: usize = 16;
/// 失效原因（只进日志），见 [`super::exec_cap_cache::invalidate`]。
#[cfg_attr(feature = "me", allow(dead_code))] // 同上
pub const INVALIDATE_ALLOWLIST_CHANGED: &str = "dispatch_allowlist_changed";
const UUID_SEPARATOR: char = '-';

/// 一条名单（UB 下发的全部条目都存，含已移出的，只给判定用）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AllowlistEntry {
    /// 归一化后的用户 uuid（[`normalize_uuid`]）。
    pub user_uuid: String,
    pub name: String,
    /// 到期时刻（毫秒）；`None` = 不限期。
    pub expires_at: Option<i64>,
    /// 最近一次加入的时刻（毫秒）。
    pub added_at: i64,
    pub removed: bool,
    pub active: bool,
}

/// 一份完整快照。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AllowlistSnapshot {
    pub entries: Vec<AllowlistEntry>,
    pub max_active: u32,
}

/// 某位同事在名单里的情况。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    Allowlisted,
    Lapsed,
    Absent,
}

/// 设置页的一条：只给未移出的（含已到期），`expired` 由宿主按修正后的时钟判。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DispatchAllowlistEntry {
    pub user_uuid: String,
    pub name: String,
    /// 毫秒；`null` = 不限期。
    pub expires_at: Option<i64>,
    pub expired: bool,
    /// 派发人仍是本企业在职成员；`false` 时按不在名单处理，但仍占名额，可以移出。
    pub active: bool,
    /// 毫秒。
    pub added_at: i64,
}

/// `dispatch_allowlist_list` / `_set` / `_remove` 的返回：按加入时间倒序。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DispatchAllowlistView {
    pub entries: Vec<DispatchAllowlistEntry>,
    /// 有效条目（未移出，含已到期）的上限。
    pub max_active: u32,
}

struct Stored {
    snapshot: AllowlistSnapshot,
    /// UB 时钟减本机时钟（毫秒）。
    skew_ms: i64,
}

type Table = HashMap<String, Stored>;

#[cfg(not(test))]
fn with_table<R>(f: impl FnOnce(&mut Table) -> R) -> R {
    use std::sync::{LazyLock, Mutex, PoisonError};
    static TABLE: LazyLock<Mutex<Table>> = LazyLock::new(Mutex::default);
    let mut table = TABLE.lock().unwrap_or_else(PoisonError::into_inner);
    f(&mut table)
}

#[cfg(test)]
thread_local! {
    static TEST_TABLE: std::cell::RefCell<Table> = std::cell::RefCell::new(Table::default());
}

#[cfg(test)]
fn with_table<R>(f: impl FnOnce(&mut Table) -> R) -> R {
    TEST_TABLE.with(|cell| f(&mut cell.borrow_mut()))
}

/// UB 响应里的 uuid 不带连字符、请求可以带；本机任务行里的写法不定。统一去掉连字符、转小写再比。
pub fn normalize_uuid(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| *c != UUID_SEPARATOR)
        .collect::<String>()
        .to_ascii_lowercase()
}

/// 写入一份快照。`server_now` 是 UB 回包里的当前时刻（毫秒），取不到传 `None`（不修正偏差）。
#[cfg_attr(feature = "me", allow(dead_code))] // 同上
pub fn replace(
    conn: &Connection,
    snapshot: AllowlistSnapshot,
    server_now: Option<i64>,
    local_now: i64,
) {
    let owner = owner_key(conn);
    let skew_ms = server_now.map_or(0, |at| at.saturating_sub(local_now));
    let changed = with_table(|table| {
        if !table.contains_key(&owner) && table.len() >= ALLOWLIST_MAX_OWNERS {
            table.clear();
        }
        let changed = table.get(&owner).is_none_or(|old| old.snapshot != snapshot);
        table.insert(owner, Stored { snapshot, skew_ms });
        changed
    });
    if changed {
        super::exec_cap_cache::invalidate(INVALIDATE_ALLOWLIST_CHANGED);
    }
}

/// 当前作用域有没有快照（没有时读状态 / 认领投递会先补拉一次）。
#[cfg_attr(feature = "me", allow(dead_code))] // 同上
pub fn is_loaded(conn: &Connection) -> bool {
    let owner = owner_key(conn);
    with_table(|table| table.contains_key(&owner))
}

fn expired(entry: &AllowlistEntry, corrected_now: i64) -> bool {
    entry.expires_at.is_some_and(|at| corrected_now >= at)
}

/// 派发人 `user_uuid` 在本人名单里的情况；没有快照按 [`Standing::Absent`]。
pub fn standing(conn: &Connection, user_uuid: &str, local_now: i64) -> Standing {
    let owner = owner_key(conn);
    let wanted = normalize_uuid(user_uuid);
    if wanted.is_empty() {
        return Standing::Absent;
    }
    with_table(|table| {
        let Some(stored) = table.get(&owner) else {
            return Standing::Absent;
        };
        let now = local_now.saturating_add(stored.skew_ms);
        match stored
            .snapshot
            .entries
            .iter()
            .find(|entry| entry.user_uuid == wanted)
        {
            Some(entry) if !entry.removed && entry.active => {
                if expired(entry, now) {
                    Standing::Lapsed
                } else {
                    Standing::Allowlisted
                }
            }
            _ => Standing::Absent,
        }
    })
}

/// 设置页视图；当前作用域没有快照时 `None`。
#[cfg_attr(feature = "me", allow(dead_code))] // 同上
pub fn view(conn: &Connection, local_now: i64) -> Option<DispatchAllowlistView> {
    let owner = owner_key(conn);
    with_table(|table| {
        let stored = table.get(&owner)?;
        let now = local_now.saturating_add(stored.skew_ms);
        let mut entries: Vec<DispatchAllowlistEntry> = stored
            .snapshot
            .entries
            .iter()
            .filter(|entry| !entry.removed)
            .map(|entry| DispatchAllowlistEntry {
                user_uuid: entry.user_uuid.clone(),
                name: entry.name.clone(),
                expires_at: entry.expires_at,
                expired: expired(entry, now),
                active: entry.active,
                added_at: entry.added_at,
            })
            .collect();
        entries.sort_by(|a, b| b.added_at.cmp(&a.added_at));
        Some(DispatchAllowlistView {
            entries,
            max_active: stored.snapshot.max_active,
        })
    })
}
