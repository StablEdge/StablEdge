//! Q-49 判定读库的短等待：任务库被锁占着时短等 + 退避后报 `ISSUE_GATE_STORE_BUSY`（与读不了分开），
//! 最坏耗时小于 sidecar 读超时；exec-gate 回包把原因码放进 `reason`，对外拒绝码不变。
//! WAL 下写事务不挡判定：判定照常完成、不报忙，读到写事务开始前已提交的状态。
//!
//! 「库忙」的两种造法见 [`super::gate_lock_fixtures`]：WAL 下普通写锁挡不住读方，要么把库切回回滚日志
//! 模式（切 WAL 失败的降级路径）再持写锁，要么在 WAL 下按排它锁模式独占库文件。

use super::exec_cap_tests::external_issue;
use super::fixtures::{create, db, parents, AGENT};
use super::gate_lock_fixtures::{
    hold_wal_exclusive, hold_write_lock, journal_mode, pending_reassign, rollback_store,
    ROLLBACK_SQL, WAL_JOURNAL_MODE,
};
use crate::issues::binding::{constraint, Constraint};
use crate::issues::codes::{
    ISSUE_EXEC_CAP_DENIED, ISSUE_GATE_STORE_BUSY, ISSUE_GATE_STORE_UNREADABLE,
};
use crate::issues::constants::ISSUES_DB_FILE;
use crate::issues::exec_cap::ExecCap;
use crate::issues::exec_cap_derive::derive_checked;
use crate::issues::gate_batch::judge;
use crate::issues::gate_read::{
    probe_attempts, probe_path, snapshot_on, with_snapshot, Patience, GATE_PATIENCE,
    GATE_WORST_CASE_MS, ISSUE_GATE_BUSY_ATTEMPTS, SIDECAR_EXEC_GATE_TIMEOUT,
};
use crate::security::server::routes::issue_exec_gate::{decide, request};
use crate::storage::db::busy::backoffs_on_this_thread;
use rusqlite::Connection;
use std::path::Path;
use std::time::Duration;

/// 测试用的短等待：同一段代码，不让用例陪着等满生产的 1s×3。
const QUICK: Patience = Patience {
    timeout: Duration::from_millis(20),
    attempts: ISSUE_GATE_BUSY_ATTEMPTS,
    base_delay: Duration::from_millis(5),
};
/// 未提交的写事务把任务改派到的会话：不在 [`AGENT`] 的归属链上。
const PENDING_ASSIGNEE: &str = "thread-pending";
const COUNT_ISSUES_SQL: &str = "SELECT count(*) FROM issue";
/// 库不忙时一次判定的探测次数：先探、复探各一次就拿到。
const FREE_PROBES_PER_GATE: u32 = 2;
/// 正向用例里判定的次数：封顶推导、受约束判定、批量判定。
const GATES_IN_PENDING_WRITE_CASE: u32 = 3;

/// 回滚日志模式（降级路径）：持写锁时 deferred 事务里的复探与裸连接先探都按退避重试后报忙。
/// 选降级路径是因为这里锁的是「拿不到 SHARED」这一层的退避计数，正是回滚日志下写方挡读方的语义。
#[test]
fn busy_store_reports_busy_after_backoff() {
    let (dir, conn) = db();
    drop(conn);
    rollback_store(dir.path());
    let _held = hold_write_lock(dir.path());
    let reader = Connection::open(dir.path().join(ISSUES_DB_FILE)).unwrap();
    let before = backoffs_on_this_thread();
    let probes_before = probe_attempts(dir.path());
    let fault = snapshot_on(&reader, QUICK, |_| ()).unwrap_err();
    assert_eq!(fault.code, ISSUE_GATE_STORE_BUSY, "{}", fault.why);
    assert_eq!(
        backoffs_on_this_thread() - before,
        ISSUE_GATE_BUSY_ATTEMPTS - 1
    );
    assert_eq!(probe_attempts(dir.path()) - probes_before, QUICK.attempts);
    assert_eq!(
        probe_path(dir.path(), QUICK).unwrap_err().code,
        ISSUE_GATE_STORE_BUSY
    );
    assert_eq!(
        probe_attempts(dir.path()) - probes_before,
        QUICK.attempts * 2
    );
}

/// WAL（默认模式）：排它锁模式独占库文件时先探报忙，持有方关掉后恢复，快照照常读、库仍是 WAL。
/// 选 WAL 手段是为了让「锁释放后恢复」在生产默认模式下成立。
#[test]
fn free_store_reads_in_snapshot_and_lock_release_recovers() {
    let (dir, conn) = db();
    drop(conn);
    let held = hold_wal_exclusive(dir.path());
    assert_eq!(
        probe_path(dir.path(), QUICK).unwrap_err().code,
        ISSUE_GATE_STORE_BUSY
    );
    drop(held);
    assert!(probe_path(dir.path(), QUICK).is_ok());
    let (count, mode) = with_snapshot(dir.path(), |conn| {
        let count: i64 = conn
            .query_row(COUNT_ISSUES_SQL, [], |row| row.get(0))
            .unwrap();
        (count, journal_mode(conn))
    })
    .unwrap();
    assert_eq!(count, 0);
    assert_eq!(mode, WAL_JOURNAL_MODE);
}

/// WAL 下另一个连接持着写事务、已写未提交：封顶推导、受约束判定与批量判定都照常完成，不报忙、
/// 不退避，读到的是写事务开始前的已提交状态（任务仍派给 [`AGENT`]）。
#[test]
fn pending_write_in_wal_does_not_block_gate() {
    let (dir, mut conn) = db();
    let (_, issue_id) = external_issue(&mut conn);
    drop(conn);
    let root = dir.path();
    let lookup = parents(&[]);
    let writer = pending_reassign(root, &issue_id, PENDING_ASSIGNEE);
    let before = backoffs_on_this_thread();
    let probes_before = probe_attempts(root);
    let derived = derive_checked(root, Some(AGENT), &lookup);
    let bound = constraint(root, AGENT, &lookup);
    let batch = judge(root, Some(AGENT), &lookup);
    let backoffs = backoffs_on_this_thread() - before;
    let probes = probe_attempts(root) - probes_before;
    writer.execute_batch(ROLLBACK_SQL).unwrap();

    assert_eq!(backoffs, 0, "写事务不该让判定读库退避");
    assert_eq!(
        probes,
        FREE_PROBES_PER_GATE * GATES_IN_PENDING_WRITE_CASE,
        "每次判定先探、复探都一次拿到读锁"
    );
    let derived = derived.expect("WAL 下写事务不挡封顶推导");
    assert_eq!(derived.cap(), Some(ExecCap::NoExec), "读到已提交的派单");
    let committed = Constraint::Bound { issue_id };
    assert_eq!(bound, committed);
    assert_eq!(batch.cap, Ok(derived));
    assert_eq!(batch.indirect, committed);
}

/// 读不了（不是数据库）不归为忙：先探放过、开库失败报 UNREADABLE。
#[test]
fn unreadable_store_is_not_busy() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join(ISSUES_DB_FILE), b"not a sqlite database").unwrap();
    assert!(probe_path(dir.path(), QUICK).is_ok());
    let fault = with_snapshot(dir.path(), |_| ()).unwrap_err();
    assert_eq!(fault.code, ISSUE_GATE_STORE_UNREADABLE);
}

#[test]
fn worst_case_stays_under_sidecar_timeout() {
    assert_eq!(GATE_PATIENCE.worst_case_ms(), 3_300);
    assert_eq!(GATE_WORST_CASE_MS, 3_800);
    assert!(GATE_WORST_CASE_MS < SIDECAR_EXEC_GATE_TIMEOUT.as_millis());
}

/// 两端常量互相登记：sidecar 读超时与宿主的 [`SIDECAR_EXEC_GATE_TIMEOUT`] 同值，忙码同值。
#[test]
fn sidecar_constants_match_host() {
    let gate = Path::new(env!("CARGO_MANIFEST_DIR")).join("../python/app/issues_gate");
    let constants = std::fs::read_to_string(gate.join("constants.py")).unwrap();
    let timeout = format!(
        "EXEC_GATE_TIMEOUT_SECONDS = {:.1}",
        SIDECAR_EXEC_GATE_TIMEOUT.as_secs_f64()
    );
    assert!(constants.contains(&timeout), "missing `{timeout}`");
    let transport = std::fs::read_to_string(gate.join("transport_constants.py")).unwrap();
    let busy = format!("ISSUE_GATE_STORE_BUSY = \"{ISSUE_GATE_STORE_BUSY}\"");
    assert!(transport.contains(&busy), "missing `{busy}`");
}

/// 生产等待下（先探 1s×3 + 退避），库忙时：封顶判定以 `ISSUE_EXEC_CAP_DENIED` 拒绝、`reason` 为忙码；
/// 间接执行判定直接以忙码拒绝。走回滚日志降级路径：生产上读方真会撞上「任务库忙」的就是这条路。
#[tokio::test]
async fn busy_store_denies_with_reason() {
    let (dir, mut conn) = db();
    create(&mut conn);
    drop(conn);
    rollback_store(dir.path());
    let held = hold_write_lock(dir.path());
    let root = dir.path().to_path_buf();
    let reply = decide(root.clone(), request(Some(AGENT), "oneshot"))
        .await
        .unwrap();
    assert!(!reply.allowed());
    assert_eq!(reply.code(), Some(ISSUE_EXEC_CAP_DENIED));
    assert_eq!(reply.reason(), Some(ISSUE_GATE_STORE_BUSY));
    assert!(reply.message().unwrap().contains(ISSUE_GATE_STORE_BUSY));
    let found = tokio::task::spawn_blocking(move || {
        constraint(&root, AGENT, &super::fixtures::parents(&[]))
    })
    .await
    .unwrap();
    drop(held);
    match found {
        crate::issues::binding::Constraint::Unclear { code, .. } => {
            assert_eq!(code, ISSUE_GATE_STORE_BUSY)
        }
        other => panic!("expected busy, got {other:?}"),
    }
}
