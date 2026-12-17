//! Q-49 执行封顶结论的短缓存：事件失效后立刻按新结论拒绝；TTL 到期重新读库；读库失败直接拒、不写缓存、
//! 不拿过期缓存放行；不同会话 / 不同用户目录各缓存各的；读库期间失效过的结论不写回；批量判定共用封顶缓存、
//! 受约束结论照样实时查。
//!
//! 测试构建里缓存按线程隔离、默认关闭，这里的用例都先 `enable_for_this_thread`，并走同步入口（同一线程）。

use super::exec_cap_tests::{constrained_users, external_issue};
use super::fixtures::{db, AGENT};
use super::gate_lock_fixtures::hold_wal_exclusive;
use crate::issues::binding::Constraint;
use crate::issues::codes::{ISSUE_EXEC_CAP_DENIED, ISSUE_GATE_STORE_BUSY};
use crate::issues::events;
use crate::issues::exec_cap::{guard_blocking, ExecCategory};
use crate::issues::exec_cap_cache::{
    self, age_all, enable_for_this_thread, invalidate, Lookup, TestCache, EXEC_CAP_CACHE_TTL,
};
use crate::issues::exec_cap_derive::Derived;
use crate::issues::gate_batch::judge_blocking;
use rusqlite::Connection;
use std::path::Path;

/// 与 `exec_cap_tests::constrained_users` 登记的无关会话同名。
const UNRELATED: &str = "thread-unrelated";
const CATEGORY: ExecCategory = ExecCategory::OneShot;
const TEST_REASON: &str = "test";

fn allowed(root: &Path, thread: &str) -> bool {
    guard_blocking(root, Some(thread), CATEGORY).is_ok()
}

fn cached(root: &Path, thread: &str) -> bool {
    matches!(exec_cap_cache::lookup(root, Some(thread)), Lookup::Hit(_))
}

/// 有任务库（暂无任务）、user.db 登记了 AGENT / UNRELATED，并打开本线程缓存（第三项持有期间有效）。
fn cached_store() -> (tempfile::TempDir, Connection, TestCache) {
    let cache = enable_for_this_thread();
    let (dir, conn) = db();
    constrained_users(dir.path());
    (dir, conn, cache)
}

#[test]
fn event_invalidation_denies_immediately() {
    let (dir, mut conn, _cache) = cached_store();
    let root = dir.path();
    assert!(allowed(root, AGENT));
    assert!(cached(root, AGENT));
    // 直接写库、不发事件：仍是缓存里的旧结论（证明确实命中了缓存）。
    let (_, issue_id) = external_issue(&mut conn);
    assert!(allowed(root, AGENT));
    // 任务事件一发，下一次判定立刻读库、按新结论拒绝。
    events::changed(&issue_id);
    assert!(!cached(root, AGENT));
    let denied = guard_blocking(root, Some(AGENT), CATEGORY).unwrap_err();
    assert_eq!(denied.code, ISSUE_EXEC_CAP_DENIED);
    assert_eq!(denied.reason, None);
}

#[test]
fn delivery_and_intake_events_also_invalidate() {
    let (dir, _conn, _cache) = cached_store();
    let root = dir.path();
    assert!(allowed(root, AGENT));
    events::delivery(AGENT);
    assert!(!cached(root, AGENT));
    assert!(allowed(root, AGENT));
    crate::issues::intake::runtime::announce(None);
    assert!(!cached(root, AGENT));
}

#[test]
fn ttl_expiry_rereads_store() {
    let (dir, mut conn, _cache) = cached_store();
    let root = dir.path();
    assert!(allowed(root, AGENT));
    external_issue(&mut conn);
    assert!(allowed(root, AGENT), "TTL 内命中缓存");
    age_all(EXEC_CAP_CACHE_TTL);
    assert!(!cached(root, AGENT));
    assert!(!allowed(root, AGENT), "TTL 到期后重新读库");
}

/// 读库失败（库忙）：直接拒、带忙码；不写缓存；过期的旧「放行」结论不会被拿来兜底。
/// 库保持默认的 WAL，按排它锁模式独占库文件造忙：验的是缓存对读库失败的处理，与忙从哪来无关。
#[test]
fn read_failure_denies_without_caching_or_stale_fallback() {
    let (dir, conn, _cache) = cached_store();
    drop(conn);
    let root = dir.path();
    assert!(allowed(root, AGENT));
    age_all(EXEC_CAP_CACHE_TTL);
    let holder = hold_wal_exclusive(root);
    let denied = guard_blocking(root, Some(AGENT), CATEGORY).unwrap_err();
    drop(holder);
    assert_eq!(denied.reason, Some(ISSUE_GATE_STORE_BUSY));
    assert!(!cached(root, AGENT));
    assert!(allowed(root, AGENT));
    assert!(cached(root, AGENT));
}

/// 归属链查不清（user.db 里没有的会话，且有已派出的外部任务）：拒绝且不缓存。
#[test]
fn unclear_chain_is_not_cached() {
    let (dir, mut conn, _cache) = cached_store();
    external_issue(&mut conn);
    let root = dir.path();
    assert!(!allowed(root, "thread-ghost"));
    assert!(!cached(root, "thread-ghost"));
}

#[test]
fn threads_and_roots_are_cached_independently() {
    let (dir, mut conn, _cache) = cached_store();
    external_issue(&mut conn);
    let root = dir.path();
    assert!(!allowed(root, AGENT));
    assert!(allowed(root, UNRELATED));
    assert!(cached(root, AGENT) && cached(root, UNRELATED));
    // 两条都在缓存里，各回各的结论。
    assert!(!allowed(root, AGENT));
    assert!(allowed(root, UNRELATED));
    // 另一个用户目录里同名会话不受影响。
    let (other, _other_conn) = db();
    constrained_users(other.path());
    assert!(allowed(other.path(), AGENT));
    assert!(!allowed(root, AGENT));
    // 没带 thread 不走缓存。
    assert!(matches!(
        exec_cap_cache::lookup(root, None),
        Lookup::Miss(None)
    ));
    assert_eq!(exec_cap_cache::len(), 3);
}

/// 读库期间发生失效：这次读到的结论不写回。
#[test]
fn invalidation_during_read_discards_result() {
    let (dir, _conn, _cache) = cached_store();
    let root = dir.path();
    let found = exec_cap_cache::settled(root, Some(AGENT), || {
        invalidate(TEST_REASON);
        Ok(Derived::Free)
    });
    assert_eq!(found, Ok(Derived::Free));
    assert!(!cached(root, AGENT));
    let Lookup::Miss(generation) = exec_cap_cache::lookup(root, Some(AGENT)) else {
        panic!("expected miss");
    };
    exec_cap_cache::store(root, Some(AGENT), &Derived::Free, generation);
    assert!(cached(root, AGENT));
}

/// 批量判定共用封顶缓存；「是否受任务约束」不缓存、每次实时查。
#[test]
fn batch_shares_cap_cache_but_reads_constraint_live() {
    let (dir, mut conn, _cache) = cached_store();
    let root = dir.path();
    let first = judge_blocking(root, Some(AGENT));
    assert_eq!(first.cap, Ok(Derived::Free));
    assert_eq!(first.indirect, Constraint::Free);
    assert!(cached(root, AGENT));
    let (_, issue_id) = external_issue(&mut conn);
    let second = judge_blocking(root, Some(AGENT));
    assert_eq!(second.cap, Ok(Derived::Free), "封顶命中缓存");
    assert!(matches!(second.indirect, Constraint::Bound { .. }));
    events::changed(&issue_id);
    let third = judge_blocking(root, Some(AGENT));
    assert!(matches!(third.cap, Ok(Derived::Capped { .. })));
}

#[test]
fn cache_is_off_unless_enabled() {
    drop(enable_for_this_thread());
    let (dir, _conn) = db();
    constrained_users(dir.path());
    assert!(allowed(dir.path(), AGENT));
    assert_eq!(exec_cap_cache::len(), 0);
    assert!(matches!(
        exec_cap_cache::lookup(dir.path(), Some(AGENT)),
        Lookup::Miss(None)
    ));
}
