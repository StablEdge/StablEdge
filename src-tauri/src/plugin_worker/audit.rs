use std::path::Path;

use rusqlite::params;

use crate::storage::db::user_schema::open_user_db;

use super::types::WorkerAuditRecord;

/// broker 结束一次调用时写入的失败状态。写入处（`broker.rs` 的 `invoke_inner`）目前仍是
/// 同值字面量，读侧（[`list_recent_failures`]）以本常量为准；改动任何一边都要同步另一边。
pub(crate) const AUDIT_STATUS_FAILED: &str = "failed";
/// [`list_recent_failures`] 未给 `limit` 时返回的条数。
pub(crate) const RECENT_FAILURES_DEFAULT_LIMIT: u32 = 10;
/// [`list_recent_failures`] 单次最多返回的条数。
pub(crate) const RECENT_FAILURES_MAX_LIMIT: u32 = 50;

/// 给 Agent 排障用的失败调用摘录：只有定位所需的元数据，不含调用参数与结果体。
/// `error` 是 broker 写入的原始 `CODE:detail` 串，detail 可能带插件自己返回的文本，
/// 由 sidecar 脱敏后才交给模型。`created_at` 是调用开始时间（毫秒，upsert 不改它）。
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct WorkerFailureRecord {
    pub created_at: i64,
    pub worker_id: Option<String>,
    pub service_id: Option<String>,
    pub method: String,
    pub policy: String,
    pub error: Option<String>,
    pub duration_ms: u64,
    pub request_id: String,
}

/// 缺省取 [`RECENT_FAILURES_DEFAULT_LIMIT`]，并夹到 `1..=RECENT_FAILURES_MAX_LIMIT`。
pub(crate) fn clamp_failure_limit(limit: Option<u32>) -> u32 {
    limit
        .unwrap_or(RECENT_FAILURES_DEFAULT_LIMIT)
        .clamp(1, RECENT_FAILURES_MAX_LIMIT)
}

/// 某插件最近失败的 Worker 调用，按开始时间倒序。插件、状态与条数都在 SQL 里过滤，
/// 走 `idx_plugin_worker_audit_plugin_created` 索引。
pub(crate) fn list_recent_failures(
    user_root: &Path,
    plugin_id: &str,
    limit: Option<u32>,
) -> rusqlite::Result<Vec<WorkerFailureRecord>> {
    let conn = open_user_db(user_root)?;
    let mut stmt = conn.prepare(
        "SELECT created_at, worker_id, service_id, method, policy, error_code,
                duration_ms, request_id
         FROM plugin_worker_audit
         WHERE plugin_id=?1 AND status=?2
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?3",
    )?;
    let rows = stmt.query_map(
        params![plugin_id, AUDIT_STATUS_FAILED, clamp_failure_limit(limit)],
        |row| {
            Ok(WorkerFailureRecord {
                created_at: row.get(0)?,
                worker_id: row.get(1)?,
                service_id: row.get(2)?,
                method: row.get(3)?,
                policy: row.get(4)?,
                error: row.get(5)?,
                duration_ms: row.get(6)?,
                request_id: row.get(7)?,
            })
        },
    )?;
    rows.collect()
}

pub fn record(user_root: &Path, item: &WorkerAuditRecord) -> rusqlite::Result<()> {
    let conn = open_user_db(user_root)?;
    conn.execute(
        "INSERT INTO plugin_worker_audit (
            audit_id, request_id, plugin_id, plugin_version, worker_id,
            worker_instance_id, service_id, layer, method, policy, status,
            error_code, duration_ms, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(audit_id) DO UPDATE SET
            policy=excluded.policy, status=excluded.status, error_code=excluded.error_code,
            duration_ms=excluded.duration_ms",
        params![
            item.audit_id,
            item.request_id,
            item.plugin_id,
            item.plugin_version,
            item.worker_id,
            item.worker_instance_id,
            item.service_id,
            item.layer.as_str(),
            item.method,
            item.policy.as_str(),
            item.status,
            item.error_code,
            item.duration_ms,
            item.created_at,
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;
