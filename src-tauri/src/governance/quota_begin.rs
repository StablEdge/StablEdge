//! 发流前在本地额度账本登记一条 pending（[`begin_local_request`]）。
//!
//! 查重与写入在同一个 IMMEDIATE 事务里；等满 `busy_timeout` 仍拿不到 `user.db` 写锁时整体退避
//! 重做（[`immediate_with_retry_as`]），用尽返回 [`QUOTA_LEDGER_BUSY`]——账本没有写入、本轮没有
//! 发出，按 request_id 幂等，调用方整体重发是安全的。

use rusqlite::{params, OptionalExtension, Transaction};
use std::path::{Path, PathBuf};

use super::codes::{QUOTA_LEDGER_BUSY, QUOTA_LEDGER_ERROR, QUOTA_REQUEST_INVALID};
use super::quota::payload_hash;
use crate::storage::db::busy::{immediate_with_retry_as, is_busy};
use crate::storage::db::open_user_db;

pub fn begin_local_request(
    user_root: &Path,
    request_id: &str,
    capability: &str,
    invocation_kind: &str,
    estimated_units: u32,
    snapshot_revision: &str,
) -> Result<bool, String> {
    let request_id = uuid::Uuid::parse_str(request_id)
        .map_err(|_| format!("{QUOTA_REQUEST_INVALID}: request_id must be UUID"))?
        .to_string();
    if capability.trim().is_empty() || invocation_kind.trim().is_empty() || estimated_units == 0 {
        return Err(format!(
            "{QUOTA_REQUEST_INVALID}: invalid capability or units"
        ));
    }
    let pending = PendingRequest {
        request_id: &request_id,
        capability,
        snapshot_revision,
        payload_hash: payload_hash(capability, invocation_kind, estimated_units),
        estimated_units,
    };
    let conn = open_user_db(user_root).map_err(|error| ledger_error(&error))?;
    immediate_with_retry_as(
        &conn,
        |tx| insert_pending(tx, &pending),
        |error| ledger_error(&error),
    )
}

/// [`begin_local_request`] 的异步入口：开库、等锁与撞锁退避都会阻塞，放到 blocking 线程池里跑，
/// 不占住 tokio 工作线程。
pub async fn begin_local_request_async(
    user_root: PathBuf,
    request_id: String,
    capability: &'static str,
    invocation_kind: &'static str,
    estimated_units: u32,
    snapshot_revision: &'static str,
) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        begin_local_request(
            &user_root,
            &request_id,
            capability,
            invocation_kind,
            estimated_units,
            snapshot_revision,
        )
    })
    .await
    .map_err(|error| format!("{QUOTA_LEDGER_ERROR}: ledger task failed: {error}"))?
}

/// 账本错误文本里的码：冒号前的前缀，且长得像错误码（大写字母、数字、下划线）。
/// 没有前缀、或前缀是 SQLite 原文（如 "Error code 19"）时兜底成 [`QUOTA_LEDGER_ERROR`]。
pub fn ledger_error_code(error: &str) -> &str {
    match error.split_once(':') {
        Some((code, _)) if is_error_code(code) => code,
        _ => QUOTA_LEDGER_ERROR,
    }
}

fn is_error_code(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
}

/// 撞锁映射成 `QUOTA_LEDGER_BUSY: ...`，其他 SQL 错误映射成 `QUOTA_LEDGER_ERROR: ...`。
fn ledger_error(error: &rusqlite::Error) -> String {
    let code = if is_busy(error) {
        QUOTA_LEDGER_BUSY
    } else {
        QUOTA_LEDGER_ERROR
    };
    format!("{code}: {error}")
}

struct PendingRequest<'a> {
    request_id: &'a str,
    capability: &'a str,
    snapshot_revision: &'a str,
    payload_hash: String,
    estimated_units: u32,
}

/// 同一 request_id 已登记且载荷相同返回 `Ok(false)`（幂等），载荷变了拒绝；否则写入 pending。
fn insert_pending(tx: &Transaction<'_>, pending: &PendingRequest<'_>) -> Result<bool, String> {
    let existing = tx
        .query_row(
            "SELECT payload_hash FROM quota_request_ledger WHERE request_id=?1",
            [pending.request_id],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| ledger_error(&error))?;
    if let Some(existing) = existing {
        return if existing == pending.payload_hash {
            Ok(false)
        } else {
            Err("IDEMPOTENCY_KEY_REUSED: quota request payload changed".to_string())
        };
    }
    let now = chrono::Utc::now().timestamp_millis();
    tx.execute(
        "INSERT INTO quota_request_ledger (
            request_id,capability,snapshot_revision,created_at,state,payload_hash,
            estimated_units,updated_at
         ) VALUES (?1,?2,?3,?4,'pending',?5,?6,?4)",
        params![
            pending.request_id,
            pending.capability,
            pending.snapshot_revision,
            now,
            pending.payload_hash,
            pending.estimated_units
        ],
    )
    .map_err(|error| ledger_error(&error))?;
    // 顺手删过了保留期的已结清行；删失败不影响这次登记，下次登记再删。
    if let Err(error) = prune_settled(tx, now) {
        tracing::warn!(%error, "quota ledger prune failed");
    }
    Ok(true)
}

/// 已结清（committed / released / failed）的账本行保留这么久：只用来按 request_id 查重，
/// 重发只会发生在几分钟内，30 天足够宽。pending / reserved 永不在这里删。
const SETTLED_RETENTION_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// 一次最多删这么多行：积压很久的老库分批清，不让某一次登记长时间占着写锁。
const PRUNE_BATCH: i64 = 500;

fn prune_settled(tx: &Transaction<'_>, now: i64) -> rusqlite::Result<usize> {
    tx.execute(
        "DELETE FROM quota_request_ledger WHERE rowid IN (
            SELECT rowid FROM quota_request_ledger
             WHERE state IN ('committed','released','failed') AND updated_at < ?1
             LIMIT ?2)",
        params![now - SETTLED_RETENTION_MS, PRUNE_BATCH],
    )
}

#[cfg(test)]
#[path = "quota_begin_tests.rs"]
mod tests;
