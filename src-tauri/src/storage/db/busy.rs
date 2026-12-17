//! SQLite 写锁争用的统一处理：开库等待时长、IMMEDIATE 写事务与有限次退避重试。
//!
//! `busy_timeout` 只覆盖"申请锁时等一等"。WAL 下有两类 BUSY 不走这段等待、立刻返回：
//! 延迟事务先读后写、升级写锁时别的连接已提交过（`SQLITE_BUSY_SNAPSHOT`），以及等满
//! `busy_timeout` 仍拿不到锁。前者靠 [`with_immediate`] 在事务开头就拿写锁消除；后者靠
//! [`retry_on_busy`] 整体重做一次短事务兜底。

use rusqlite::{Connection, ErrorCode, Transaction, TransactionBehavior};
use std::time::Duration;

/// 所有 SQLite 开库点统一的 `busy_timeout`。
///
/// 取 8 秒：大会话整段保存（正文逐段写入 + 可见内容 FTS 重建）在慢盘上实测可接近 5 秒，
/// 原来的 5 秒会让排在后面的短写偶发 `database is locked`；又要明显短于 sidecar 等宿主
/// 提交缓存边界的 15 秒超时，等锁失败时仍能以本地错误收场，而不是先被对端超时打断。
pub const SQLITE_BUSY_TIMEOUT: Duration = Duration::from_secs(8);

/// BUSY / LOCKED 时整体重做的总尝试次数（含首次）。
pub const BUSY_RETRY_MAX_ATTEMPTS: u32 = 3;

/// 第一次重试前的退避；之后每次翻倍。
pub const BUSY_RETRY_BASE_DELAY: Duration = Duration::from_millis(100);

// 仅测试可见的观测点：本线程累计进入退避的次数。重试循环在调用线程上同步执行，
// 线程局部计数不受并行测试互相干扰，测试据此断言"是否退避"而不依赖墙钟。
#[cfg(test)]
thread_local! {
    static BACKOFFS_ON_THIS_THREAD: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

/// 本线程至今进入退避的累计次数；测试取前后差值。
#[cfg(test)]
pub(crate) fn backoffs_on_this_thread() -> u32 {
    BACKOFFS_ON_THIS_THREAD.with(std::cell::Cell::get)
}

/// 错误是否是锁争用（`SQLITE_BUSY` / `SQLITE_LOCKED` 及其扩展码，含 `BUSY_SNAPSHOT`）。
pub fn is_busy(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
    )
}

/// 遇到锁争用时按 [`BUSY_RETRY_MAX_ATTEMPTS`] / [`BUSY_RETRY_BASE_DELAY`] 退避重做 `op`；
/// 其他错误立即返回，不重试。`op` 必须是可整体重做的单条语句或完整短事务。
///
/// 退避用线程休眠：只在阻塞上下文（`spawn_blocking`、同步存储函数）里调用。
pub fn retry_on_busy<T>(op: impl FnMut() -> rusqlite::Result<T>) -> rusqlite::Result<T> {
    retry_on_busy_with(BUSY_RETRY_MAX_ATTEMPTS, BUSY_RETRY_BASE_DELAY, op)
}

/// 同 [`retry_on_busy`]，次数与退避由调用方给：尽力而为的清理步骤与测试用。
pub(crate) fn retry_on_busy_with<T>(
    max_attempts: u32,
    base_delay: Duration,
    mut op: impl FnMut() -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    let mut attempt = 1;
    loop {
        match op() {
            Err(error) if is_busy(&error) && attempt < max_attempts => {
                let delay = base_delay * (1_u32 << (attempt - 1));
                tracing::warn!(attempt, max_attempts, %error, "sqlite busy; retrying");
                #[cfg(test)]
                BACKOFFS_ON_THIS_THREAD.with(|count| count.set(count.get() + 1));
                std::thread::sleep(delay);
                attempt += 1;
            }
            result => return result,
        }
    }
}

/// 在 IMMEDIATE 事务里执行 `f` 并提交：事务开头就拿写锁，先读后写的校验与写入原子，
/// 且争用时走 `busy_timeout` 等待而不是返回 `BUSY_SNAPSHOT`。`f` 出错时事务回滚。
pub fn with_immediate<T>(
    conn: &Connection,
    f: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let value = f(&tx)?;
    tx.commit()?;
    Ok(value)
}

/// [`with_immediate`] + [`retry_on_busy`]：一个可整体重做的短写事务。
pub fn immediate_with_retry<T>(
    conn: &Connection,
    mut f: impl FnMut(&Transaction<'_>) -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    retry_on_busy(|| with_immediate(conn, &mut f))
}

/// 领域错误版的 [`immediate_with_retry`]：事务体返回 `Result<T, E>`。
///
/// 开事务、提交撞锁争用时整体重做；事务体返回的错误（配额、CAS 冲突，以及事务体里已映射成
/// 领域错误的 SQL 错误）回滚后原样返回，不重试。IMMEDIATE 开头已持有写锁，事务体内的
/// 语句不会再撞写锁争用。开事务 / 提交本身的 SQL 错误经 `from_sqlite` 转成 `E`。
pub fn immediate_with_retry_as<T, E>(
    conn: &Connection,
    mut f: impl FnMut(&Transaction<'_>) -> Result<T, E>,
    from_sqlite: impl FnOnce(rusqlite::Error) -> E,
) -> Result<T, E> {
    let outcome = retry_on_busy(|| {
        let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
        match f(&tx) {
            Ok(value) => tx.commit().map(|()| Ok(value)),
            // 事务在 drop 时回滚。
            Err(error) => Ok(Err(error)),
        }
    });
    outcome.unwrap_or_else(|error| Err(from_sqlite(error)))
}

#[cfg(test)]
#[path = "busy_tests.rs"]
mod tests;
