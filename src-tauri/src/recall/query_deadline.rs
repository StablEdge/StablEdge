//! recall 查询的宿主侧期限（046 故障）。
//!
//! sidecar 等网关最多 15s（`python/app/tools/conversation_constants.py::RECALL_GATEWAY_TIMEOUT_SECONDS`），超时后客户端放弃，但 `spawn_blocking` 里的 SQLite
//! 查询会照样跑完，重试越多叠得越多，拖慢整个 user.db。这里在同一连接上挂一个计时器：到
//! [`RECALL_QUERY_DEADLINE`] 还没结束就 `sqlite3_interrupt`，查询以 `OperationInterrupted` 失败，
//! 路由把它报成 [`RECALL_QUERY_TIMEOUT`]（504），sidecar 拿到的是带码的原因而不是空的读超时。
//!
//! 计时器线程在 [`QueryDeadline`] 被丢弃时随通道断开退出；查询已经结束后才触发的中断是空操作
//! （SQLite 在没有活动语句时会清掉中断标记）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::Connection;

/// 宿主中断 recall 查询的期限；须小于 sidecar 等网关的超时，留出序列化与回传的余量。
pub const RECALL_QUERY_DEADLINE: Duration = Duration::from_secs(10);
/// 查询超过期限被宿主中断。
pub const RECALL_QUERY_TIMEOUT: &str = "RECALL_QUERY_TIMEOUT";

pub struct QueryDeadline {
    expired: Arc<AtomicBool>,
    limit: Duration,
    _cancel: Sender<()>,
}

impl QueryDeadline {
    /// 给 `conn` 上接下来的查询挂期限；返回值存活期间有效。
    pub fn arm(conn: &Connection, limit: Duration) -> Self {
        let interrupt = conn.get_interrupt_handle();
        let expired = Arc::new(AtomicBool::new(false));
        let (cancel, cancelled) = mpsc::channel::<()>();
        let flag = Arc::clone(&expired);
        std::thread::spawn(move || {
            if let Err(RecvTimeoutError::Timeout) = cancelled.recv_timeout(limit) {
                flag.store(true, Ordering::Release);
                interrupt.interrupt();
            }
        });
        Self {
            expired,
            limit,
            _cancel: cancel,
        }
    }

    pub fn expired(&self) -> bool {
        self.expired.load(Ordering::Acquire)
    }

    /// 期限已到时把查询错误改写成 [`RECALL_QUERY_TIMEOUT`]，其余原样返回。
    pub fn explain(&self, message: String) -> String {
        if self.expired() {
            timeout_message(self.limit)
        } else {
            message
        }
    }
}

pub fn timeout_message(limit: Duration) -> String {
    format!(
        "{RECALL_QUERY_TIMEOUT}: recall query ran longer than {}s and was stopped by the host; \
         read a narrower range (smaller limit, or page with before/after)",
        limit.as_secs()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// sidecar 等网关的超时，与 `conversation_constants.RECALL_GATEWAY_TIMEOUT_SECONDS` 一致。
    const SIDECAR_GATEWAY_TIMEOUT: Duration = Duration::from_secs(15);
    const SLOW_QUERY: &str = "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n)
                              SELECT count(*) FROM n";

    #[test]
    fn interrupts_long_query_and_explains_with_code() {
        let conn = Connection::open_in_memory().expect("db");
        let deadline = QueryDeadline::arm(&conn, Duration::from_millis(50));
        let result = conn.query_row(SLOW_QUERY, [], |row| row.get::<_, i64>(0));
        assert!(result.is_err());
        assert!(deadline.expired());
        let message = deadline.explain("RECALL_INDEX_UNAVAILABLE: interrupted".into());
        assert!(message.starts_with(RECALL_QUERY_TIMEOUT));
    }

    #[test]
    fn fast_query_keeps_original_error_and_connection_stays_usable() {
        let conn = Connection::open_in_memory().expect("db");
        {
            let deadline = QueryDeadline::arm(&conn, RECALL_QUERY_DEADLINE);
            let one: i64 = conn
                .query_row("SELECT 1", [], |row| row.get(0))
                .expect("query");
            assert_eq!(one, 1);
            assert!(!deadline.expired());
            assert_eq!(deadline.explain("X: y".into()), "X: y");
        }
        let two: i64 = conn
            .query_row("SELECT 2", [], |row| row.get(0))
            .expect("query");
        assert_eq!(two, 2);
    }

    #[test]
    fn host_deadline_is_shorter_than_sidecar_timeout() {
        assert!(RECALL_QUERY_DEADLINE < SIDECAR_GATEWAY_TIMEOUT);
    }
}
