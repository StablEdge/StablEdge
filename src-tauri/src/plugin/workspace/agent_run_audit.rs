//! `plugin_agent_run` 审计（Q459 契约 §7）：插件来源的每次 Agent 发起在来源校验时写一行，
//! 通过和拒绝都记，不存正文。来源校验排在定时认领、绑定复核、「对话正在跑」等检查之前，
//! 通过后这一轮仍可能被后面拒掉，那时审计行不改；前端排队重发用同一个 `run_id`，只记第一次
//! （`ON CONFLICT DO NOTHING`）。保留 [`AGENT_RUN_RETENTION_DAYS`] 天、不限行数（用户 Q-13 定），写入后在同一个
//! 事务里按 `created_at` 全表删过期行，不另开定时器。
//!
//! 写入或修剪失败只告警、不让这轮发送失败（同 `mcp::service_exec` 的审计做法）。卸载插件不删
//! 审计行（`purge_data` 不清这张表），审计要能追溯已卸载插件做过什么；重置应用、删账号数据时
//! 随 user.db 一起清。所有开发预览共用保留 id `__studio-preview`。

use rusqlite::{params, Connection};

use crate::storage::db::busy::immediate_with_retry;

use super::PluginWorkspaceService;

/// 审计行保留天数（用户 Q-13 定：30 天，不限行数）。
pub(super) const AGENT_RUN_RETENTION_DAYS: i64 = 30;
const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

/// 来源校验通过、已交给后续发送流程；不保证这一轮最终发出。同一 `run_id` 只记第一次。
pub(super) const OUTCOME_ACCEPTED: &str = "accepted";
/// 宿主拒绝了这一轮，`reject_code` 带错误码。
pub(super) const OUTCOME_REJECTED: &str = "rejected";

const INSERT_SQL: &str = "INSERT INTO plugin_agent_run (run_id, plugin_id, plugin_version, \
     workspace_id, surface_kind, thread_id, model_key, summon, has_capture, outcome, \
     reject_code, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12) \
     ON CONFLICT(run_id) DO NOTHING";
/// 走 `idx_plugin_agent_run_created`。
const PRUNE_EXPIRED_SQL: &str = "DELETE FROM plugin_agent_run WHERE created_at < ?1";

/// 一行审计。时间是毫秒；`summon` 只存名称清单的 JSON；`has_capture` 按这一轮带了图片附件推断。
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct AgentRunAuditRow {
    pub run_id: String,
    pub plugin_id: String,
    pub plugin_version: Option<String>,
    pub workspace_id: Option<String>,
    pub surface_kind: String,
    pub thread_id: Option<String>,
    pub model_key: Option<String>,
    pub summon: Option<String>,
    pub has_capture: bool,
    pub outcome: &'static str,
    pub reject_code: Option<&'static str>,
    pub created_at: i64,
}

/// 写一行并按保留规则修剪，同一个短写事务。
pub(super) fn record_and_prune(conn: &Connection, row: &AgentRunAuditRow) -> rusqlite::Result<()> {
    immediate_with_retry(conn, |tx| {
        tx.execute(
            INSERT_SQL,
            params![
                row.run_id,
                row.plugin_id,
                row.plugin_version,
                row.workspace_id,
                row.surface_kind,
                row.thread_id,
                row.model_key,
                row.summon,
                row.has_capture,
                row.outcome,
                row.reject_code,
                row.created_at,
            ],
        )?;
        prune_expired(tx, row.created_at)
    })
}

/// 全表删早于保留期的行，不分插件、不分结果。
pub(super) fn prune_expired(conn: &Connection, now_ms: i64) -> rusqlite::Result<()> {
    let cutoff = now_ms - AGENT_RUN_RETENTION_DAYS * MS_PER_DAY;
    conn.execute(PRUNE_EXPIRED_SQL, params![cutoff])?;
    Ok(())
}

impl PluginWorkspaceService {
    /// 尽力写审计：失败只告警（不带正文，只带插件与结果），调用方照常继续。
    pub(super) fn record_agent_run(&self, row: &AgentRunAuditRow) {
        let result = crate::storage::db::open_user_db(&self.user_root())
            .and_then(|conn| record_and_prune(&conn, row));
        if let Err(error) = result {
            tracing::warn!(
                event = "plugin_agent_run_audit_failed",
                plugin_id = %row.plugin_id,
                outcome = row.outcome,
                error = %error,
                "plugin agent run audit write failed"
            );
        }
    }
}

#[cfg(test)]
#[path = "agent_run_audit_tests.rs"]
mod tests;
