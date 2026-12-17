//! 增量保存（`thread_messages_patch`）的写锁争用退避。
//!
//! 大对话整段保存会长时间持有 `user.db` 写锁。增量保存撞锁时若直接失败，前端会退回整段
//! 保存，锁越忙整段保存越多、占锁越久。失败的那次事务已整体回滚、正文版本没动，可以原样
//! 重做；版本冲突与无法套用（`Conflict` / `Refused`）是业务结果，不重试。

use rusqlite::Connection;
use serde_json::Value;

use super::save_timing::timed_retrying;
use super::{patch_messages_if_revision, PatchOutcome};
use crate::commands::error::SerializableError;
use crate::commands::storage::codes::THREAD_MESSAGES_BUSY;
use crate::commands::storage::types::thread_err;
use crate::storage::db::busy::{is_busy, retry_on_busy};

/// 增量保存落库失败的步骤名（错误信息前缀）；不以 `.db` 结尾，免得被存储域检查当成数据库文件。
const PATCH_DB_STEP: &str = "thread_messages_patch.write";

/// [`patch_messages_if_revision`] + BUSY 退避（次数与退避见 `storage::db::busy`）。
pub(in crate::commands::storage) fn patch_messages_retrying(
    conn: &Connection,
    thread_id: &str,
    upserts: &[Value],
    removed_ids: &[String],
    expected_revision: i64,
) -> rusqlite::Result<PatchOutcome> {
    let segments = (upserts.len() + removed_ids.len()) as i64;
    timed_retrying("thread_messages_patch", thread_id, segments, || {
        retry_on_busy(|| {
            patch_messages_if_revision(conn, thread_id, upserts, removed_ids, expected_revision)
        })
    })
}

/// 增量保存的 SQL 错误转 IPC 错误：退避用尽仍撞锁时给 [`THREAD_MESSAGES_BUSY`]（前端据此
/// 退避重发增量、不退回整段保存），其他错误仍是 `THREAD_OP_FAILED`。
pub(in crate::commands::storage) fn patch_error(error: rusqlite::Error) -> SerializableError {
    if is_busy(&error) {
        return SerializableError::retryable(
            THREAD_MESSAGES_BUSY,
            format!("{PATCH_DB_STEP}: {error}"),
        );
    }
    thread_err(PATCH_DB_STEP, error)
}

#[cfg(test)]
#[path = "patch_retry_tests.rs"]
mod tests;
