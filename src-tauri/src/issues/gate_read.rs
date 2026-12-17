//! Gateway 判定读任务库的短等待（Q-49）：任务库被锁占着、读方拿不到读锁时，判定不陪着等满全局的
//! [`SQLITE_BUSY_TIMEOUT`]（8s），而是短等、有限次退避，仍拿不到读锁就以
//! [`ISSUE_GATE_STORE_BUSY`] fail-closed，和「库打不开 / 读出错」（[`ISSUE_GATE_STORE_UNREADABLE`]）分开报。
//!
//! 任务库有两种日志模式（见 `store_wal`），读方会不会忙、快照怎么来各不相同：
//! - WAL（默认）：读不阻塞写、写也不阻塞读。别的连接开着写事务（哪怕已写未提交）也不挡判定，
//!   只有库文件被独占时（WAL 恢复、切日志模式、排它锁模式的连接）读方才会忙；
//! - 回滚日志（切 WAL 失败的降级：`store_wal::switch` 拿不到锁只记警告，库留在原模式）：读写互斥，
//!   写方提交或长写事务持写锁（PENDING / EXCLUSIVE）期间读方拿不到 SHARED，短等待主要是为这条路。
//!
//! 三步：
//! 1. 先探（[`GATE_PATIENCE`]）：用一个不迁移的裸连接按短等待 + 退避探读锁。`service::open` 内部按全局
//!    8s 等锁且签名冻结，先探过再开，才不会在开库这一步的只读校验上陪着占锁方干等。裸连接只读 schema
//!    表、不设任何 pragma，不会改动日志模式，并在第 2 步前关掉，不占着锁干扰首开时的 WAL 切换；
//! 2. `service::open`（每进程首开的迁移 / 切 WAL / 收尾仍由它负责）；
//! 3. 复探（[`RECHECK_PATIENCE`]）：在 deferred 事务里再探一次、开起读事务，判定的后续查询都在同一个快照上：
//!    - WAL：拿到的是开读事务时已提交内容的一致快照，写方可以并发提交，但不影响本快照；
//!    - 回滚日志：拿到 SHARED 锁，持 SHARED 期间写方无法提交，中途不再撞写锁。
//!
//!    只等一次、更短：第 1 步刚探到过，这里仍忙说明占锁方又抢到了，直接按忙报。
//!
//! 最坏等锁耗时（[`GATE_WORST_CASE_MS`]，编译期断言）必须小于 sidecar 等回包的读超时 [`SIDECAR_EXEC_GATE_TIMEOUT`]，
//! 否则 sidecar 先超时，只能报成笼统的「宿主判定超时」。

use super::binding::{store_busy_why, store_unreadable_why};
use super::codes::{ISSUE_GATE_STORE_BUSY, ISSUE_GATE_STORE_UNREADABLE};
use super::constants::ISSUES_DB_FILE;
use crate::storage::db::busy::{is_busy, retry_on_busy_with};
use rusqlite::Connection;
use std::path::Path;
use std::time::{Duration, Instant};

/// 判定读库单次等锁上限。取 1s：任务库的写事务都是短事务（毫秒级），等 1s 还拿不到说明对面是
/// 迁移、恢复或大批量同步这类长写，再等也是让 Agent 干等；交给退避重试兜几次即可。
pub const ISSUE_GATE_BUSY_TIMEOUT: Duration = Duration::from_secs(1);
/// 先探的总尝试次数（含首次）：首次 + 2 次重试。
pub const ISSUE_GATE_BUSY_ATTEMPTS: u32 = 3;
/// 第一次重试前的退避，之后翻倍（100ms、200ms），与全局 `BUSY_RETRY_BASE_DELAY` 同口径。
pub const ISSUE_GATE_BUSY_BASE_DELAY: Duration = Duration::from_millis(100);
/// 开库后复探的等锁上限（只试一次）。
pub const ISSUE_GATE_RECHECK_TIMEOUT: Duration = Duration::from_millis(500);
/// sidecar 等 exec-gate 回包的读超时，与 `python/app/issues_gate/constants.py` 的
/// `EXEC_GATE_TIMEOUT_SECONDS` 同值（两端各有 parity 测试）。宿主最坏等锁耗时必须小于它。
pub const SIDECAR_EXEC_GATE_TIMEOUT: Duration = Duration::from_secs(5);
/// 判定等锁超过这个时长就打一条 warn，便于事后定位是谁占着库。
pub const ISSUE_GATE_SLOW_LOCK_LOG: Duration = Duration::from_millis(500);
/// 探测语句：只读 schema 表，开销可忽略，用来开起读事务（回滚日志下即拿 SHARED 锁）。
const READ_PROBE_SQL: &str = "SELECT count(*) FROM sqlite_master";

/// 一次读锁探测的等待策略。
#[derive(Debug, Clone, Copy)]
pub(crate) struct Patience {
    pub timeout: Duration,
    pub attempts: u32,
    pub base_delay: Duration,
}

/// 开库前的先探。
pub(crate) const GATE_PATIENCE: Patience = Patience {
    timeout: ISSUE_GATE_BUSY_TIMEOUT,
    attempts: ISSUE_GATE_BUSY_ATTEMPTS,
    base_delay: ISSUE_GATE_BUSY_BASE_DELAY,
};

/// 开库后的复探。
pub(crate) const RECHECK_PATIENCE: Patience = Patience {
    timeout: ISSUE_GATE_RECHECK_TIMEOUT,
    attempts: 1,
    base_delay: ISSUE_GATE_BUSY_BASE_DELAY,
};

impl Patience {
    /// 最坏等锁总时长（毫秒）：每次尝试都等满 `timeout`，加上各次退避（`base_delay` 逐次翻倍）。
    pub(crate) const fn worst_case_ms(self) -> u128 {
        let mut total = self.timeout.as_millis() * self.attempts as u128;
        let mut retry = 0;
        while retry + 1 < self.attempts {
            total += self.base_delay.as_millis() << retry;
            retry += 1;
        }
        total
    }
}

/// 一次判定读库的最坏等锁耗时：先探 + 复探（1s×3 + 0.1s + 0.2s + 0.5s = 3.8s）。
pub(crate) const GATE_WORST_CASE_MS: u128 =
    GATE_PATIENCE.worst_case_ms() + RECHECK_PATIENCE.worst_case_ms();

// 编译期守住：宿主最坏等锁耗时必须小于 sidecar 读超时，否则 sidecar 先超时、报不出「任务库忙」。
const _: () = assert!(GATE_WORST_CASE_MS < SIDECAR_EXEC_GATE_TIMEOUT.as_millis());

/// 读库失败：`code` 是 [`ISSUE_GATE_STORE_BUSY`] 或 [`ISSUE_GATE_STORE_UNREADABLE`]，`why` 给人看。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreFault {
    pub code: &'static str,
    pub why: String,
}

impl StoreFault {
    /// 库打不开、读出错。`service::open` 只返回字符串错误（签名冻结），开库阶段的失败都归这一类。
    pub fn unreadable(error: &dyn std::fmt::Display) -> Self {
        Self {
            code: ISSUE_GATE_STORE_UNREADABLE,
            why: store_unreadable_why(error),
        }
    }

    pub fn from_sqlite(error: &rusqlite::Error) -> Self {
        if is_busy(error) {
            Self {
                code: ISSUE_GATE_STORE_BUSY,
                why: store_busy_why(error),
            }
        } else {
            Self::unreadable(error)
        }
    }
}

/// 打开任务库，在同一个只读快照上执行 `f`。拿不到读锁（短等 + 退避后）或开库失败返回 [`StoreFault`]。
/// WAL 下别的连接开着写事务不算忙：`f` 读到的是写事务提交前的状态。
pub fn with_snapshot<T>(
    user_root: &Path,
    f: impl FnOnce(&Connection) -> T,
) -> Result<T, StoreFault> {
    let conn = open_probed(user_root)?;
    snapshot_on(&conn, RECHECK_PATIENCE, f)
}

/// [`with_snapshot`] 的后半段：在给定连接上开 deferred 事务、探读锁，再执行 `f`；事务在返回时回滚。
/// deferred 事务在第一条查询（即探测）时才开起读事务：WAL 下从这一刻起固定快照，回滚日志下从这一刻起持 SHARED。
pub(crate) fn snapshot_on<T>(
    conn: &Connection,
    patience: Patience,
    f: impl FnOnce(&Connection) -> T,
) -> Result<T, StoreFault> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| StoreFault::from_sqlite(&e))?;
    let probed = probe(&tx, patience);
    // 复探改过等待；之后的查询若意外撞锁，仍按全局口径等。
    tx.busy_timeout(crate::storage::db::busy::SQLITE_BUSY_TIMEOUT)
        .map_err(|e| StoreFault::from_sqlite(&e))?;
    probed?;
    Ok(f(&tx))
}

/// 先探读锁再走 `service::open`。越档重校（[`super::binding::bind`]）直接用：它之后可能写库，
/// 用的是 `service::open` 设好的全局等待。
pub fn open_probed(user_root: &Path) -> Result<Connection, StoreFault> {
    probe_path(user_root, GATE_PATIENCE)?;
    super::service::open(user_root).map_err(|e| StoreFault::unreadable(&e))
}

/// 裸连接（不迁移、不收尾、不设 pragma）探读锁。只把「忙」当失败：其余错误交给随后的 `service::open` 报。
/// 连接在函数返回时关掉，不与随后 `service::open` 的连接并存，也不留锁。
pub(crate) fn probe_path(user_root: &Path, patience: Patience) -> Result<(), StoreFault> {
    let Ok(conn) = Connection::open(user_root.join(ISSUES_DB_FILE)) else {
        return Ok(());
    };
    match probe(&conn, patience) {
        Err(fault) if fault.code == ISSUE_GATE_STORE_BUSY => Err(fault),
        _ => Ok(()),
    }
}

fn probe(conn: &Connection, patience: Patience) -> Result<(), StoreFault> {
    conn.busy_timeout(patience.timeout)
        .map_err(|e| StoreFault::from_sqlite(&e))?;
    let started = Instant::now();
    let probed = retry_on_busy_with(patience.attempts, patience.base_delay, || {
        #[cfg(test)]
        probe_log::record(conn);
        conn.query_row(READ_PROBE_SQL, [], |row| row.get::<_, i64>(0))
    });
    let waited = started.elapsed();
    if waited >= ISSUE_GATE_SLOW_LOCK_LOG {
        tracing::warn!(
            waited_ms = u64::try_from(waited.as_millis()).unwrap_or(u64::MAX),
            acquired = probed.is_ok(),
            "issues gate waited long for the store read lock"
        );
    }
    probed.map(drop).map_err(|e| StoreFault::from_sqlite(&e))
}

/// 该用户库在本进程至今探读锁的累计次数；测试取前后差值。只为取规范化路径打开一个连接
/// （SQLite 开库不取锁），库被独占时也能调。
#[cfg(test)]
pub(crate) fn probe_attempts(user_root: &Path) -> u32 {
    Connection::open(user_root.join(ISSUES_DB_FILE)).map_or(0, |conn| probe_log::count(&conn))
}

/// 测试观测点：按库文件记「探读锁」的尝试次数（每执行一次 [`READ_PROBE_SQL`] 记一次，先探与复探都算）。
///
/// 路由把判定放在 `spawn_blocking` 线程上跑，线程局部计数（如 `backoffs_on_this_thread`）在用例线程上看不到，
/// 所以与 `store_verified::migrate_runs` 一样按库路径记在进程级表里：每个用例的临时库路径各不相同，
/// 并行测试互不干扰。键取 SQLite 规范化后的库文件名（`Connection::path`），与连接怎么打开无关。
#[cfg(test)]
mod probe_log {
    use rusqlite::Connection;
    use std::collections::BTreeMap;
    use std::sync::{Mutex, PoisonError};

    static PROBES: Mutex<BTreeMap<String, u32>> = Mutex::new(BTreeMap::new());

    fn key(conn: &Connection) -> Option<String> {
        conn.path()
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
    }

    pub(super) fn record(conn: &Connection) {
        if let Some(key) = key(conn) {
            *PROBES
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .entry(key)
                .or_default() += 1;
        }
    }

    pub(super) fn count(conn: &Connection) -> u32 {
        key(conn).map_or(0, |key| {
            PROBES
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&key)
                .copied()
                .unwrap_or(0)
        })
    }
}
