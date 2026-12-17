//! thread 当前用量段的解析与持久化（每轮发送前执行）。
//!
//! 写入是尽力而为的：用量段只用于把同一模式下的连续轮次归到一段统计，写不进去时本轮仍用
//! 算出来的段继续发送。大对话整段保存会长时间持有 `user.db` 写锁，这里不能因为排不上锁
//! 就让整轮发送失败。

use crate::storage::db::busy::{immediate_with_retry, is_busy};
use rusqlite::{params, Connection};
use std::time::Duration;

/// 写用量段时这一次写入专用的 `busy_timeout`。配合 `immediate_with_retry` 的 3 次尝试与
/// 100 + 200ms 退避，最坏约 3.3 秒就降级继续发送，不被尽力写入拖住。
pub(crate) const USAGE_SEGMENT_BUSY_TIMEOUT: Duration = Duration::from_secs(1);

type ExistingSegment = (Option<String>, Option<String>);

/// 解析并持久化 thread 当前用量段。显式段优先；旧客户端未携带段时复用同模式
/// 当前段，模式发生变化或旧数据为空则采用宿主生成的 fallback 段。
///
/// 段与模式签名都没变时不写库。需要写时撞锁争用会退避重试，仍拿不到写锁只记 warn 并返回
/// 算出来的段；thread 行不存在（`QueryReturnedNoRows`）等其他错误照旧返回。
pub fn resolve_thread_usage_segment(
    conn: &Connection,
    thread_id: &str,
    requested_segment_id: Option<&str>,
    mode_signature: &str,
    fallback_segment_id: &str,
) -> rusqlite::Result<String> {
    let existing = read_existing(conn, thread_id);
    let selected = select_segment(
        existing.as_ref(),
        requested_segment_id,
        mode_signature,
        fallback_segment_id,
    );
    let unchanged = existing.as_ref().is_some_and(|(segment, signature)| {
        segment.as_deref() == Some(selected.as_str())
            && signature.as_deref() == Some(mode_signature)
    });
    if unchanged {
        return Ok(selected);
    }
    let written = with_busy_timeout(conn, USAGE_SEGMENT_BUSY_TIMEOUT, || {
        immediate_with_retry(conn, |tx| {
            tx.execute(
                "UPDATE thread SET usage_segment_id = ?2, mode_signature = ?3 WHERE id = ?1",
                params![thread_id, selected, mode_signature],
            )
        })
    })?;
    match written {
        Ok(0) => Err(rusqlite::Error::QueryReturnedNoRows),
        Ok(_) => Ok(selected),
        Err(error) if is_busy(&error) => {
            tracing::warn!(
                thread_id,
                %error,
                "usage segment not persisted: database busy; continuing with resolved segment"
            );
            Ok(selected)
        }
        Err(error) => Err(error),
    }
}

fn read_existing(conn: &Connection, thread_id: &str) -> Option<ExistingSegment> {
    conn.query_row(
        "SELECT usage_segment_id, mode_signature FROM thread WHERE id = ?1",
        [thread_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .ok()
}

fn select_segment(
    existing: Option<&ExistingSegment>,
    requested_segment_id: Option<&str>,
    mode_signature: &str,
    fallback_segment_id: &str,
) -> String {
    requested_segment_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| {
            existing.and_then(|(segment, signature)| {
                let signature = signature.as_deref().unwrap_or_default();
                let same_mode = signature.is_empty() || signature == mode_signature;
                segment
                    .as_deref()
                    .filter(|value| !value.is_empty() && same_mode)
                    .map(str::to_owned)
            })
        })
        .unwrap_or_else(|| fallback_segment_id.to_owned())
}

/// 只在 `f` 执行期间把连接的 `busy_timeout` 换成 `timeout`，结束后恢复原值，
/// 不影响同一连接上之后的其他语句。
fn with_busy_timeout<T>(
    conn: &Connection,
    timeout: Duration,
    f: impl FnOnce() -> T,
) -> rusqlite::Result<T> {
    let previous_ms: u64 = conn.pragma_query_value(None, "busy_timeout", |row| row.get(0))?;
    conn.busy_timeout(timeout)?;
    let value = f();
    conn.busy_timeout(Duration::from_millis(previous_ms))?;
    Ok(value)
}

#[cfg(test)]
#[path = "usage_segment_tests.rs"]
mod tests;
