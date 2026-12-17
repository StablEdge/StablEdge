//! 映射表的校验与回填：按 FTS rowid 分批逐行比对 `(rowid, thread_id, segment_id)`，
//! 不一致的区间在一个短 IMMEDIATE 事务里按 FTS 现状重建。
//!
//! 只比行数、最大 rowid 之类的便宜信号会漏检：SQLite 删掉最大 rowid 后再插入会复用同一个
//! rowid。所以逐行比对；读 FTS 内容影子表的前两列，不读正文。
//!
//! 每批先在一个读事务里取 FTS 的下一批 rowid，再取映射在同一 rowid 区间 `(lo, hi]` 的行；
//! 最后一批的 `hi` 取 `i64::MAX`，顺带清掉指向已不存在的 FTS 行的映射。校验期间别的连接照常
//! 写入（写入同时维护 FTS 与映射），重建时在写事务里按当时的 FTS 现状重算，不受影响。

use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OpenFlags, Transaction, TransactionBehavior};

use crate::storage::db::busy::SQLITE_BUSY_TIMEOUT;
use crate::storage::db::conversation_fts_key::{
    try_ensure_table, RUNTIME_KEY_CONVERSATION_FTS_KEY_TOKEN, SQL_KEY_DELETE_RANGE, SQL_KEY_RANGE,
    SQL_KEY_REFILL_RANGE_SHADOW, SQL_KEY_REFILL_RANGE_VTAB, SQL_SOURCE_PAGE_SHADOW,
    SQL_SOURCE_PAGE_VTAB,
};
use crate::storage::db::runtime_set;

/// 每批比对的 FTS 行数。
pub(super) const RECONCILE_BATCH_ROWS: i64 = 500;
/// 后台校验最多跑几轮（失败重试与期间被要求重跑都算）；用尽后本进程不再用映射。
const RECONCILE_MAX_ROUNDS: u32 = 5;
/// 失败后等多久重试。
const RECONCILE_RETRY_DELAY: Duration = Duration::from_secs(30);
#[cfg(not(test))]
const RECONCILE_THREAD_NAME: &str = "conversation-fts-key";
/// 第一批的下界（开区间）。
const RANGE_START: i64 = i64::MIN;
/// 最后一批的上界（闭区间）。
const RANGE_END: i64 = i64::MAX;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ReconcileStats {
    /// 比对过的 FTS 行数。
    pub scanned: usize,
    /// 批数。
    pub batches: usize,
    /// 不一致、被重建的批数。
    pub repaired_batches: usize,
}

type KeyRow = (i64, String, String);

struct Source {
    page: &'static str,
    refill: &'static str,
}

const SHADOW_SOURCE: Source = Source {
    page: SQL_SOURCE_PAGE_SHADOW,
    refill: SQL_KEY_REFILL_RANGE_SHADOW,
};

const VTAB_SOURCE: Source = Source {
    page: SQL_SOURCE_PAGE_VTAB,
    refill: SQL_KEY_REFILL_RANGE_VTAB,
};

/// 影子表是 FTS5 内部格式，读不到就退回虚表。
fn pick_source(conn: &Connection) -> &'static Source {
    if conn.prepare(SQL_SOURCE_PAGE_SHADOW).is_ok() {
        &SHADOW_SOURCE
    } else {
        &VTAB_SOURCE
    }
}

fn read_rows(conn: &Connection, sql: &str, lo: i64, bound: i64) -> rusqlite::Result<Vec<KeyRow>> {
    let mut statement = conn.prepare_cached(sql)?;
    let mut rows = Vec::new();
    for row in statement.query_map(params![lo, bound], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    })? {
        rows.push(row?);
    }
    Ok(rows)
}

struct BatchCheck {
    hi: i64,
    scanned: usize,
    consistent: bool,
}

fn check_batch(
    conn: &Connection,
    source: &Source,
    lo: i64,
    batch: i64,
) -> rusqlite::Result<BatchCheck> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Deferred)?;
    let fts = read_rows(&tx, source.page, lo, batch)?;
    let full = i64::try_from(fts.len()).is_ok_and(|len| len >= batch);
    let hi = match fts.last() {
        Some(last) if full => last.0,
        _ => RANGE_END,
    };
    let keys = read_rows(&tx, SQL_KEY_RANGE, lo, hi)?;
    tx.commit()?;
    Ok(BatchCheck {
        hi,
        scanned: fts.len(),
        consistent: fts == keys,
    })
}

fn repair_range(conn: &Connection, source: &Source, lo: i64, hi: i64) -> rusqlite::Result<()> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    tx.execute(SQL_KEY_DELETE_RANGE, params![lo, hi])?;
    tx.execute(source.refill, params![lo, hi])?;
    tx.commit()
}

/// 跑一轮完整校验，成功后写入新令牌并返回。不得在事务里调用。
fn reconcile(conn: &Connection, batch: i64) -> rusqlite::Result<(ReconcileStats, String)> {
    let started = Instant::now();
    try_ensure_table(conn)?;
    let source = pick_source(conn);
    let batch = batch.max(1);
    let mut stats = ReconcileStats::default();
    let mut lo = RANGE_START;
    loop {
        let check = check_batch(conn, source, lo, batch)?;
        stats.batches += 1;
        stats.scanned += check.scanned;
        if !check.consistent {
            repair_range(conn, source, lo, check.hi)?;
            stats.repaired_batches += 1;
        }
        if check.hi == RANGE_END {
            break;
        }
        lo = check.hi;
    }
    let token = uuid::Uuid::new_v4().to_string();
    runtime_set(conn, RUNTIME_KEY_CONVERSATION_FTS_KEY_TOKEN, &token)?;
    tracing::info!(
        scanned = stats.scanned,
        batches = stats.batches,
        repaired_batches = stats.repaired_batches,
        elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
        "conversation fts key reconciled"
    );
    Ok((stats, token))
}

/// 后台校验用的独立连接。不带 CREATE：库文件已被删掉时不要凭空建一个空库。
fn open(path: &str) -> rusqlite::Result<Connection> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(SQLITE_BUSY_TIMEOUT)?;
    Ok(conn)
}

/// 后台线程主体：校验直到成功且期间没人要求重跑；失败按间隔重试，轮数用尽记为失败。
pub(super) fn run(path: &str) {
    for round in 1..=RECONCILE_MAX_ROUNDS {
        match open(path).and_then(|conn| reconcile(&conn, RECONCILE_BATCH_ROWS)) {
            Ok((_, token)) => {
                if !super::finish(path, token) {
                    return;
                }
            }
            Err(error) => {
                tracing::warn!(round, error = %error, "conversation fts key reconcile failed");
                if round < RECONCILE_MAX_ROUNDS {
                    std::thread::sleep(RECONCILE_RETRY_DELAY);
                }
            }
        }
    }
    tracing::warn!("conversation fts key disabled for this session; using full scans");
    super::fail(path);
}

#[cfg(not(test))]
pub(super) fn spawn(path: String) {
    let worker_path = path.clone();
    let spawned = std::thread::Builder::new()
        .name(RECONCILE_THREAD_NAME.to_owned())
        .spawn(move || run(&worker_path));
    if let Err(error) = spawned {
        tracing::warn!(error = %error, "conversation fts key reconcile thread failed to start");
        super::fail(&path);
    }
}

/// 测试里不起后台线程：状态停在「校验中」（整表扫 + 维护映射），由测试显式调
/// [`reconcile_with_batch`] 推进。
#[cfg(test)]
pub(super) fn spawn(_path: String) {}

/// 在调用方连接上同步跑校验并更新进程内状态。不得在事务里调用。
#[cfg(test)]
pub(super) fn reconcile_with_batch(
    conn: &Connection,
    batch: i64,
) -> rusqlite::Result<ReconcileStats> {
    loop {
        let (stats, token) = reconcile(conn, batch)?;
        match super::db_path(conn) {
            Some(path) if super::finish(&path, token) => continue,
            _ => return Ok(stats),
        }
    }
}
