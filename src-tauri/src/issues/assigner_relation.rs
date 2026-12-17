//! 同事派来的任务：派发人是不是本人的垂直上级，内存快照。
//!
//! UB 在只读详情 `GET /api/v1/shares/{share_uuid}` 的 `task.assigner_relation.is_vertical_superior`
//! 上每次读取实时算；放行判定在每次工具调用的同步路径上，不能每次都联网，所以宿主只在内存里记一份快照：
//! - 只认这个布尔值，`basis` 只用来展示；只在本机读详情（[`record_fetched`]）时写入，通知载荷和改状态
//!   接口的回包都不写；
//! - key 是「本机任务库路径（随企业与登录用户而不同）+ share_uuid」，切换企业、账号或退出登录后旧条目
//!   读不到；只在当前账号映射为接收方（`role = assignee`）的任务上写入和读取；
//! - 有效期 [`RELATION_SNAPSHOT_TTL`]：过期不沿用旧值，按「不知道」处理（默认不允许），人员调岗或离职
//!   最多延迟这么久生效；
//! - 快照用过 [`RELATION_REFRESH_AFTER`] 或已过期时，判定顺手请宿主后台再拉（[`set_refresher`]），
//!   一直在跑的任务不会到点突然被拦；同一条 [`RELATION_REFRESH_RETRY`] 内只请求一次；
//! - 每次读到结果在本地审计里记一笔（任务 id、拉取时间、结果），结论变了让执行封顶的短缓存失效。
//!
//! 测试构建里按线程隔离。

use super::audit::{self, Entry, KIND_ASSIGNER_RELATION};
use super::codes::IssueResult;
use super::colleague::constants::ROLE_ASSIGNEE;
use super::colleague::store as task_store;
use crate::collab_types::task_views::ShareAssignerRelation;
use rusqlite::Connection;
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// 快照有效期：10 分钟（维护者定）。
pub const RELATION_SNAPSHOT_TTL: Duration = Duration::from_secs(10 * 60);
/// 用过这么久就请后台刷新：有效期的一半，留出失败重试的余量。
pub const RELATION_REFRESH_AFTER: Duration = Duration::from_secs(5 * 60);
/// 同一条快照两次刷新请求的最小间隔。
pub const RELATION_REFRESH_RETRY: Duration = Duration::from_secs(30);
/// 条数上限：满了先清过期的，仍满就整表清空（清了只是按「不知道」直到下一次拉取）。
pub const RELATION_SNAPSHOT_MAX_ENTRIES: usize = 512;

/// 失效原因（只进日志），见 [`super::exec_cap_cache::invalidate`]。
pub const INVALIDATE_RELATION_CHANGED: &str = "assigner_relation_changed";

/// 审计原因：是上级 / 不是上级 / UB 没带关系字段 / 拉取失败。
pub const AUDIT_REASON_SUPERIOR: &str = "vertical_superior";
pub const AUDIT_REASON_NOT_SUPERIOR: &str = "not_vertical_superior";
pub const AUDIT_REASON_MISSING: &str = "relation_missing";
pub const AUDIT_REASON_FETCH_FAILED: &str = "fetch_failed";

/// 判定时看到的关系。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Relation {
    Superior,
    NotSuperior,
    /// 没有快照或已过期（拉取失败、还没拉到、UB 没带）。
    Unknown,
}

type Key = (String, String);

#[derive(Default)]
struct Table {
    snapshots: HashMap<Key, (bool, Instant)>,
    requested: HashMap<Key, Instant>,
}

type Refresher = Box<dyn Fn(String) + Send + Sync>;
static REFRESHER: OnceLock<Refresher> = OnceLock::new();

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

fn key(conn: &Connection, share_uuid: &str) -> Key {
    (owner_key(conn), share_uuid.to_owned())
}

/// 本机任务库（随企业与登录用户而不同）作为内存快照的作用域。写入（命令里开的库）和判定（守门开的库）
/// 是两条连接：去掉 Windows 长路径前缀、统一小写再比。派发白名单快照（[`super::dispatch_allowlist`]）同口径。
pub(super) fn owner_key(conn: &Connection) -> String {
    let path = conn.path().unwrap_or_default();
    path.trim_start_matches(LONG_PATH_PREFIX).to_lowercase()
}

const LONG_PATH_PREFIX: &str = r"\\?\";

/// 应用启动时登记后台刷新（参数是 share_uuid，刷新时用当前账号）；只登记一次。
pub fn set_refresher(refresher: impl Fn(String) + Send + Sync + 'static) {
    if REFRESHER.set(Box::new(refresher)).is_err() {
        tracing::warn!("assigner relation refresher already installed");
    }
}

/// 本机读详情拿到的关系（`fetched` 为 `Err` 表示拉取失败）：只对当前账号是接收方的任务生效。
/// 记快照与审计；拉取失败只记审计、不动快照（过期后自然按「不知道」）。
pub fn record_fetched(
    conn: &Connection,
    share_uuid: &str,
    fetched: Result<Option<&ShareAssignerRelation>, ()>,
    now: i64,
) -> IssueResult<()> {
    let Some(row) = task_store::by_share(conn, share_uuid)? else {
        return Ok(());
    };
    if row.info.role != ROLE_ASSIGNEE {
        return Ok(());
    }
    let reason = match fetched {
        Err(()) => AUDIT_REASON_FETCH_FAILED,
        Ok(None) => AUDIT_REASON_MISSING,
        Ok(Some(found)) if found.is_vertical_superior => AUDIT_REASON_SUPERIOR,
        Ok(Some(_)) => AUDIT_REASON_NOT_SUPERIOR,
    };
    if let Ok(relation) = fetched {
        observe(
            key(conn, share_uuid),
            relation.map(|r| r.is_vertical_superior),
        );
    }
    let detail = serde_json::json!({ "share_uuid": share_uuid, "fetched_at": now }).to_string();
    let entry = Entry {
        issue_id: &row.issue_id,
        kind: KIND_ASSIGNER_RELATION,
        mandate_id: None,
        tier: None,
        allowed: reason == AUDIT_REASON_SUPERIOR,
        reason,
        detail: &detail,
    };
    audit::record(conn, &entry, now)
}

fn observe(key: Key, superior: Option<bool>) {
    let now = Instant::now();
    let changed = with_table(|table| {
        table.requested.remove(&key);
        let before = table.snapshots.get(&key).map(|(superior, _)| *superior);
        match superior {
            Some(value) => {
                if table.snapshots.len() >= RELATION_SNAPSHOT_MAX_ENTRIES {
                    table.snapshots.retain(|_, (_, at)| {
                        now.saturating_duration_since(*at) < RELATION_SNAPSHOT_TTL
                    });
                }
                if table.snapshots.len() >= RELATION_SNAPSHOT_MAX_ENTRIES {
                    table.snapshots.clear();
                }
                table.snapshots.insert(key, (value, now));
            }
            None => {
                table.snapshots.remove(&key);
            }
        }
        before.unwrap_or(false) != superior.unwrap_or(false)
    });
    if changed {
        super::exec_cap_cache::invalidate(INVALIDATE_RELATION_CHANGED);
    }
}

/// 派发人与本人的关系：快照在有效期内才算数。快照旧了或没有时顺手请后台刷新。
pub fn relation(conn: &Connection, share_uuid: &str) -> Relation {
    let key = key(conn, share_uuid);
    let now = Instant::now();
    let (found, refresh) = with_table(|table| {
        let found = table.snapshots.get(&key).copied();
        let age = found.map(|(_, at)| now.saturating_duration_since(at));
        let fresh = age.is_some_and(|age| age < RELATION_SNAPSHOT_TTL);
        let stale = age.is_none_or(|age| age >= RELATION_REFRESH_AFTER);
        let asked_recently = table
            .requested
            .get(&key)
            .is_some_and(|at| now.saturating_duration_since(*at) < RELATION_REFRESH_RETRY);
        let refresh = stale && !asked_recently && REFRESHER.get().is_some();
        if refresh {
            table.requested.insert(key.clone(), now);
        }
        (
            found.filter(|_| fresh).map(|(superior, _)| superior),
            refresh,
        )
    });
    if refresh {
        if let Some(refresher) = REFRESHER.get() {
            refresher(share_uuid.to_owned());
        }
    }
    match found {
        Some(true) => Relation::Superior,
        Some(false) => Relation::NotSuperior,
        None => Relation::Unknown,
    }
}

/// 快照在有效期内（读状态命令据此决定要不要先拉一次）。不触发后台刷新。
pub fn is_fresh(conn: &Connection, share_uuid: &str) -> bool {
    let key = key(conn, share_uuid);
    let now = Instant::now();
    with_table(|table| {
        table
            .snapshots
            .get(&key)
            .is_some_and(|(_, at)| now.saturating_duration_since(*at) < RELATION_SNAPSHOT_TTL)
    })
}

/// 测试：把当前线程的快照都往前拨 `by`，模拟时间流逝。
#[cfg(test)]
pub fn age_all(by: Duration) {
    with_table(|table| {
        for (_, at) in table.snapshots.values_mut() {
            *at = at.checked_sub(by).unwrap_or(*at);
        }
    });
}
